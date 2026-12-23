import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { getOrCreateBridgeToken } from '../mcp/token-store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TEST_PORT = 19400;

// Minimal valid MP4 ftyp box bytes ("ftypisom")
const MOCK_MP4_BYTES = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
]);

function startMockVideoServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.url === '/mock.mp4') {
        res.writeHead(200, {
          'content-type': 'video/mp4',
          'content-length': MOCK_MP4_BYTES.length,
        });
        res.end(MOCK_MP4_BYTES);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/mock.mp4` });
    });
  });
}

async function main() {
  const token = getOrCreateBridgeToken();
  const mockCdn = await startMockVideoServer();
  const child = spawn(process.execPath, [path.join(ROOT, 'mcp', 'server.mjs')], {
    env: { ...process.env, DOUBAO_BRIDGE_PORT: String(TEST_PORT) },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const rl = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  let seq = 0;

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const msg = JSON.parse(trimmed);
    if (msg.id != null && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  });

  function rpc(method, params = {}) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`RPC timeout: ${method}`)), 10000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  let ws = null;
  const tmpFiles = [];

  try {
    // 1. MCP Initialize & tools/list
    const init = await rpc('initialize', { protocolVersion: '2024-11-05' });
    assert.equal(init.result.serverInfo.name, 'doubao-video-offload-bridge');

    const tools = await rpc('tools/list');
    const names = tools.result.tools.map((t) => t.name);
    assert.ok(names.includes('get_doubao_status'));
    assert.ok(names.includes('generate_video_doubao'));

    // 2. Connect mock extension over WebSocket
    ws = new WebSocket(`ws://127.0.0.1:${TEST_PORT}/ext?token=${token}`);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    ws.send(JSON.stringify({ type: 'hello', version: '1.0.0', paused: false }));

    let mode = 'url';
    ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.type === 'request' && msg.action === 'generate_video') {
        const result =
          mode === 'url'
            ? {
                activeModel: 'Seedance 2.0 Mini',
                appliedSettings: {
                  model: { ok: true, value: 'Seedance 2.0 Mini' },
                  ratioDuration: { ok: true, aspectRatio: { ok: true, value: '16:9' }, duration: { ok: true, value: '4s' } },
                },
                warnings: [],
                videoUrl: mockCdn.url,
                width: 1280,
                height: 720,
                durationSec: 4,
              }
            : {
                activeModel: 'Seedance 2.0 Mini',
                appliedSettings: {},
                warnings: [],
                mimeType: 'video/mp4',
                videoBase64: MOCK_MP4_BYTES.toString('base64'),
                width: 1280,
                height: 720,
                durationSec: 4,
              };

        ws.send(JSON.stringify({ type: 'response', id: msg.id, ok: true, result }));
      }
    });

    // 3. Test URL streaming download mode
    mode = 'url';
    const tmpUrlOut = path.join(os.tmpdir(), `doubao-check-url-${Date.now()}.mp4`);
    tmpFiles.push(tmpUrlOut);
    const urlRes = await rpc('tools/call', {
      name: 'generate_video_doubao',
      arguments: {
        prompt: 'character idle breathing on green screen',
        outputPath: tmpUrlOut,
        model: 'Seedance 2.0 Mini',
        aspectRatio: '16:9',
        duration: 4,
      },
    });
    assert.ok(!urlRes.result.isError, `URL mode failed: ${JSON.stringify(urlRes.result)}`);
    const urlBytes = fs.readFileSync(tmpUrlOut);
    assert.ok(urlBytes.equals(MOCK_MP4_BYTES), 'URL-downloaded MP4 bytes did not match mock payload');

    // 4. Test base64 fallback mode
    mode = 'base64';
    const tmpB64Out = path.join(os.tmpdir(), `doubao-check-b64-${Date.now()}.mp4`);
    tmpFiles.push(tmpB64Out);
    const b64Res = await rpc('tools/call', {
      name: 'generate_video_doubao',
      arguments: {
        prompt: 'character sword attack on green screen',
        outputPath: tmpB64Out,
      },
    });
    assert.ok(!b64Res.result.isError, `base64 mode failed: ${JSON.stringify(b64Res.result)}`);
    const b64Bytes = fs.readFileSync(tmpB64Out);
    assert.ok(b64Bytes.equals(MOCK_MP4_BYTES), 'base64-saved MP4 bytes did not match mock payload');

    console.log(
      'ALL CHECKS PASSED: MCP handshake, WebSocket bridge, URL streaming MP4 download, and base64 fallback MP4 save verified.',
    );
  } finally {
    if (ws) ws.close();
    child.kill();
    mockCdn.server.close();
    for (const f of tmpFiles) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {
        // Ignore cleanup failure.
      }
    }
  }
}

main().catch((err) => {
  console.error('CHECK FAILED:', err);
  process.exit(1);
});
