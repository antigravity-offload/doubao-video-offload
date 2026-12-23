import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { getOrCreateBridgeToken } from './token-store.mjs';
import { acceptWebSocketUpgrade } from './ws-server.mjs';

const SERVER_NAME = process.env.DOUBAO_MCP_SERVER_NAME || 'doubao-video-offload-bridge';
const SERVER_VERSION = '1.0.0';
const BRIDGE_PORT = Number(process.env.DOUBAO_BRIDGE_PORT || 19225);
const BRIDGE_HOST = '127.0.0.1';
const BRIDGE_TOKEN = getOrCreateBridgeToken();
const MAX_HTTP_BODY_BYTES = 256 * 1024 * 1024;
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const EXT_TO_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const VALID_MODELS = [
  'Seedance 2.0 Mini',
  'Seedance 2.0 Fast',
  'Seedance 2.0',
  'Seedance 2.5 Flash',
  'Seedance 2.5',
  'Seedance 2.6 Flash',
  'Seedance 2.6',
];

const TOOLS = [
  {
    name: 'get_doubao_status',
    description:
      'Check Chrome MV3 extension connectivity to Doubao Web (www.doubao.com/chat/), whether video generation mode is active, current model/aspect ratio/duration, and optional DOM probe for diagnostics.',
    inputSchema: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      additionalProperties: false,
      properties: {
        probeDom: {
          type: 'boolean',
          default: false,
          description: 'Include a compact DOM probe of video controls, toolbar buttons, inputs, and video elements',
        },
      },
    },
  },
  {
    name: 'generate_video_doubao',
    description:
      'Generate a video via your logged-in Doubao Web tab (www.doubao.com/chat/) using daily free quota, defaulting to Seedance 2.0 Mini at 16:9 and 4s, optionally uploading first/last frame or reference images and saving the resulting MP4 directly to disk.',
    inputSchema: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      additionalProperties: false,
      required: ['prompt', 'outputPath'],
      properties: {
        prompt: {
          type: 'string',
          minLength: 1,
          description: 'Video generation prompt describing motion, camera, and background stability',
        },
        outputPath: {
          type: 'string',
          minLength: 1,
          description: 'Absolute file path to save the generated MP4 video (e.g. d:/MyProject/tmp/idle-raw.mp4)',
        },
        model: {
          type: 'string',
          default: 'Seedance 2.0 Mini',
          description: `Target Doubao video model (${VALID_MODELS.join(' / ')}). Default: Seedance 2.0 Mini (free quota friendly).`,
        },
        aspectRatio: {
          type: 'string',
          enum: ['自动', 'Auto', '16:9', '9:16', '4:3', '3:4', '1:1', '21:9'],
          default: '16:9',
          description: 'Video aspect ratio (default: 16:9). "Auto" is normalized to "自动".',
        },
        duration: {
          type: 'integer',
          minimum: 4,
          maximum: 15,
          default: 4,
          description: 'Video duration in seconds (4 to 15, default: 4)',
        },
        firstFrameImagePath: {
          type: 'string',
          description: 'Optional absolute path to a local first-frame / keyframe image to upload',
        },
        lastFrameImagePath: {
          type: 'string',
          description: 'Optional absolute path to a local last-frame image to upload',
        },
        referenceImagePaths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of additional local reference image absolute paths',
        },
        newChat: {
          type: 'boolean',
          default: true,
          description: 'Start a fresh Doubao chat before generating (true) or reuse the current thread (false)',
        },
        dryRun: {
          type: 'boolean',
          default: false,
          description: 'Configure video mode, model, ratio/duration, upload images, and fill prompt without clicking send',
        },
        timeoutMs: {
          type: 'integer',
          minimum: 30000,
          maximum: 600000,
          default: 300000,
          description: 'Maximum milliseconds to wait for video generation to complete (default: 300000 / 5 min)',
        },
      },
    },
  },
];

// ============================================================================
// Leader / Follower Bridge Hub (127.0.0.1:19225)
// ============================================================================
let isLeader = false;
let extSocket = null;
let extMeta = { version: null, paused: false, tabUrl: null, currentModel: null };
let reqSeq = 0;
const pendingExtCalls = new Map();

function callExtension(action, payload = {}, timeoutMs = 330000) {
  if (!extSocket || extSocket.closed) {
    return Promise.reject(
      new Error(
        `Chrome MV3 extension is not connected to ws://${BRIDGE_HOST}:${BRIDGE_PORT}/ext. Load the extension/ folder in chrome://extensions and open https://www.doubao.com/chat/`,
      ),
    );
  }
  const id = `ext_${Date.now()}_${++reqSeq}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingExtCalls.delete(id);
      reject(new Error(`Chrome extension timed out handling "${action}".`));
    }, timeoutMs);

    pendingExtCalls.set(id, {
      resolve: (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });

    extSocket.sendText(JSON.stringify({ type: 'request', id, action, payload }));
  });
}

function loadSingleImage(rawPath, role) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return null;
  const absPath = path.resolve(rawPath.trim());
  if (!fs.existsSync(absPath)) {
    throw new Error(`Reference image not found (${role}): ${absPath}`);
  }
  const ext = path.extname(absPath).toLowerCase();
  const mimeType = EXT_TO_MIME[ext] || 'image/png';
  const data = fs.readFileSync(absPath);
  return {
    name: path.basename(absPath),
    mimeType,
    role,
    base64: data.toString('base64'),
  };
}

function loadReferenceImages(args) {
  const results = [];
  const seen = new Set();

  const pushIfNew = (rawPath, role) => {
    if (typeof rawPath !== 'string' || !rawPath.trim()) return;
    const absPath = path.resolve(rawPath.trim());
    const key = `${role}:${absPath.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    const img = loadSingleImage(absPath, role);
    if (img) results.push(img);
  };

  if (args.firstFrameImagePath) pushIfNew(args.firstFrameImagePath, 'first_frame');
  if (args.lastFrameImagePath) pushIfNew(args.lastFrameImagePath, 'last_frame');
  if (Array.isArray(args.referenceImagePaths)) {
    for (const p of args.referenceImagePaths) {
      pushIfNew(p, 'reference');
    }
  }
  return results;
}

function normalizeAspectRatio(ratio) {
  if (!ratio) return '16:9';
  const r = String(ratio).trim();
  if (/^auto$/i.test(r)) return '自动';
  return r;
}

function resolveVideoSavePath(baseOutputPath) {
  const abs = path.resolve(baseOutputPath.trim());
  const parsed = path.parse(abs);
  const ext = parsed.ext || '.mp4';
  return path.join(parsed.dir, `${parsed.name}${ext}`);
}

async function saveVideoResult(res, outputPath) {
  const targetPath = resolveVideoSavePath(outputPath);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });

  // Priority 1: Direct base64 payload from extension (e.g., blob: URL or authenticated fetch)
  if (typeof res.videoBase64 === 'string' && res.videoBase64.length > 0) {
    const cleanB64 = res.videoBase64.replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(cleanB64, 'base64');
    if (buf.length === 0) {
      throw new Error('Extension returned empty videoBase64 payload.');
    }
    fs.writeFileSync(targetPath, buf);
    return {
      path: targetPath,
      mimeType: res.mimeType || 'video/mp4',
      bytes: buf.length,
      width: res.width || null,
      height: res.height || null,
      durationSec: res.durationSec || null,
      source: 'base64',
    };
  }

  // Priority 2: Direct HTTP(S) stream download from Node using returned CDN/signed URL
  const candidateUrl = res.downloadUrl || res.videoUrl || '';
  if (/^https?:\/\//i.test(candidateUrl)) {
    const resp = await fetch(candidateUrl, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        Referer: 'https://www.doubao.com/',
        Origin: 'https://www.doubao.com',
        'User-Agent': res.userAgent || DEFAULT_USER_AGENT,
      },
      signal: AbortSignal.timeout(120000),
    });

    if (!resp.ok) {
      throw new Error(
        `Failed to download video from CDN (HTTP ${resp.status} ${resp.statusText}). videoUrl=${candidateUrl}`,
      );
    }

    const contentType = String(resp.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html') || contentType.includes('application/json')) {
      throw new Error(
        `Video URL returned unexpected content-type "${contentType}" instead of video stream. videoUrl=${candidateUrl}`,
      );
    }

    if (!resp.body) {
      throw new Error(`Video download response had an empty body. videoUrl=${candidateUrl}`);
    }

    const tmpPath = `${targetPath}.part-${Date.now()}`;
    try {
      const ws = fs.createWriteStream(tmpPath);
      await pipeline(Readable.fromWeb(resp.body), ws);
      const stat = fs.statSync(tmpPath);
      if (stat.size === 0) {
        throw new Error(`Downloaded video file is empty (0 bytes). videoUrl=${candidateUrl}`);
      }
      fs.renameSync(tmpPath, targetPath);
      return {
        path: targetPath,
        mimeType: contentType && contentType.startsWith('video/') ? contentType.split(';')[0] : res.mimeType || 'video/mp4',
        bytes: stat.size,
        width: res.width || null,
        height: res.height || null,
        durationSec: res.durationSec || null,
        source: res.downloadUrl ? 'download_url' : 'video_url',
      };
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure.
      }
      throw err;
    }
  }

  const extraText = res.text ? ` Page text: ${res.text.slice(0, 300)}` : '';
  throw new Error(`Doubao finished without returning any downloadable videoBase64 or videoUrl.${extraText}`);
}

async function executeLocally(toolName, args = {}) {
  const hasExt = Boolean(extSocket && !extSocket.closed);

  if (toolName === 'get_doubao_status') {
    if (!hasExt) {
      return JSON.stringify(
        {
          extensionConnected: false,
          bridgePort: BRIDGE_PORT,
          hint: `Chrome MV3 extension is not connected to ws://${BRIDGE_HOST}:${BRIDGE_PORT}/ext. Load the extension/ folder in chrome://extensions and open https://www.doubao.com/chat/.`,
        },
        null,
        2,
      );
    }
    const data = await callExtension('status', { probeDom: Boolean(args.probeDom) }, 25000);
    return JSON.stringify(
      {
        extensionConnected: true,
        extensionVersion: extMeta.version,
        bridgePort: BRIDGE_PORT,
        ...data,
      },
      null,
      2,
    );
  }

  if (toolName === 'generate_video_doubao') {
    const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
    const outputPath = typeof args.outputPath === 'string' ? args.outputPath.trim() : '';
    if (!prompt) throw new Error('Missing required parameter: prompt');
    if (!outputPath) throw new Error('Missing required parameter: outputPath');

    const timeoutMs = Math.min(Math.max(Number(args.timeoutMs || 300000), 30000), 600000);
    const durationRaw = args.duration === undefined ? 4 : Number(args.duration);
    if (!Number.isFinite(durationRaw) || durationRaw < 4 || durationRaw > 15) {
      throw new Error(`Invalid duration: ${args.duration}. Must be an integer between 4 and 15 seconds.`);
    }
    const duration = Math.round(durationRaw);
    const aspectRatio = normalizeAspectRatio(args.aspectRatio);
    const model = typeof args.model === 'string' && args.model.trim() ? args.model.trim() : 'Seedance 2.0 Mini';
    const referenceImages = loadReferenceImages(args);

    const payload = {
      prompt,
      model,
      aspectRatio,
      duration,
      referenceImages,
      newChat: args.newChat !== undefined ? Boolean(args.newChat) : true,
      dryRun: Boolean(args.dryRun),
      timeoutMs,
    };

    const res = await callExtension('generate_video', payload, timeoutMs + 45000);
    if (res.dryRun || payload.dryRun) {
      return JSON.stringify(
        {
          ok: true,
          dryRun: true,
          model: res.activeModel || model,
          appliedSettings: res.appliedSettings || {},
          warnings: res.warnings || [],
          domProbe: res.domProbe || null,
        },
        null,
        2,
      );
    }
    const savedFile = await saveVideoResult(res, outputPath);

    return JSON.stringify(
      {
        ok: true,
        model: res.activeModel || model,
        appliedSettings: res.appliedSettings || {},
        warnings: res.warnings || [],
        savedFile,
        videoUrl: res.videoUrl || null,
        downloadUrl: res.downloadUrl || undefined,
        text: res.text ? res.text.slice(0, 400) : undefined,
      },
      null,
      2,
    );
  }

  throw new Error(`Unknown tool: ${toolName}`);
}

async function forwardToLeader(toolName, args) {
  const res = await fetch(`http://${BRIDGE_HOST}:${BRIDGE_PORT}/rpc`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-bridge-token': BRIDGE_TOKEN,
    },
    body: JSON.stringify({ toolName, args }),
    signal: AbortSignal.timeout(Number(args?.timeoutMs || 300000) + 60000),
  });
  const body = await res.json();
  if (!res.ok || body.isError) {
    throw new Error(body.error || `Hub RPC error (${res.status})`);
  }
  return body.text;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_HTTP_BODY_BYTES) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function startHubServer() {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', `http://${BRIDGE_HOST}:${BRIDGE_PORT}`);

      if (req.method === 'GET' && url.pathname === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            server: SERVER_NAME,
            version: SERVER_VERSION,
            bridgePort: BRIDGE_PORT,
            extensionConnected: Boolean(extSocket && !extSocket.closed),
            paused: extMeta.paused,
          }),
        );
        return;
      }

      if (req.method === 'POST' && url.pathname === '/rpc') {
        if (req.headers['x-bridge-token'] !== BRIDGE_TOKEN) {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ isError: true, error: 'Invalid bridge token' }));
          return;
        }
        try {
          const { toolName, args } = await readJsonBody(req);
          const text = await executeLocally(toolName, args || {});
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ isError: false, text }));
        } catch (err) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ isError: true, error: err.message }));
        }
        return;
      }

      res.writeHead(404);
      res.end();
    });

    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url || '/', `http://${BRIDGE_HOST}:${BRIDGE_PORT}`);
      const origin = String(req.headers.origin || '');
      const hasValidOrigin =
        origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://');
      const hasValidToken =
        req.headers['x-bridge-token'] === BRIDGE_TOKEN || url.searchParams.get('token') === BRIDGE_TOKEN;

      if (url.pathname !== '/ext' || (!hasValidOrigin && !hasValidToken)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      const ws = acceptWebSocketUpgrade(req, socket, head);
      if (!ws) return;

      if (extSocket && !extSocket.closed) {
        extSocket.close(1000);
      }
      extSocket = ws;

      ws.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }

        if (msg.type === 'pong') return;

        if (msg.type === 'hello') {
          extMeta = {
            version: msg.version || null,
            paused: Boolean(msg.paused),
            tabUrl: msg.tabUrl || null,
            currentModel: msg.currentModel || null,
          };
          return;
        }

        if (msg.type === 'state_update') {
          if (typeof msg.paused === 'boolean') extMeta.paused = msg.paused;
          if (msg.currentModel) extMeta.currentModel = msg.currentModel;
          return;
        }

        if (msg.type === 'response' && msg.id && pendingExtCalls.has(msg.id)) {
          const entry = pendingExtCalls.get(msg.id);
          pendingExtCalls.delete(msg.id);
          if (msg.ok) entry.resolve(msg.result || {});
          else entry.reject(new Error(msg.error || 'Extension command failed'));
        }
      });

      ws.on('close', () => {
        if (extSocket === ws) extSocket = null;
        for (const [id, entry] of pendingExtCalls.entries()) {
          pendingExtCalls.delete(id);
          entry.reject(new Error('Chrome extension disconnected mid-request.'));
        }
      });

      ws.on('error', () => {
        // Handled on close.
      });
    });

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        isLeader = false;
        resolve(false);
      } else {
        process.stderr.write(`[${SERVER_NAME}] Hub error: ${err.message}\n`);
        isLeader = false;
        resolve(false);
      }
    });

    server.listen(BRIDGE_PORT, BRIDGE_HOST, () => {
      isLeader = true;
      const keepalive = setInterval(() => {
        if (extSocket && !extSocket.closed) {
          extSocket.sendText(JSON.stringify({ type: 'ping', ts: Date.now() }));
        }
      }, 20000);
      keepalive.unref();
      resolve(true);
    });
  });
}

// ============================================================================
// Zero-Dependency MCP Stdio JSON-RPC 2.0 Transport
// ============================================================================
function sendJsonRpc(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

async function handleRpcMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;

  if (id === undefined || id === null) return;

  try {
    if (method === 'initialize') {
      sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2024-11-05',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        },
      });
      return;
    }

    if (method === 'ping') {
      sendJsonRpc({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      sendJsonRpc({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const text = isLeader
          ? await executeLocally(toolName, toolArgs)
          : await forwardToLeader(toolName, toolArgs);
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: String(text) }] },
        });
      } catch (err) {
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: `Doubao video offload failed: ${err.message}` }],
          },
        });
      }
      return;
    }

    sendJsonRpc({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  } catch (err) {
    sendJsonRpc({
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: err.message || 'Internal error' },
    });
  }
}

await startHubServer();

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const parsed = JSON.parse(trimmed);
    handleRpcMessage(parsed);
  } catch (err) {
    process.stderr.write(`[${SERVER_NAME}] Invalid JSON-RPC line: ${err.message}\n`);
  }
});
