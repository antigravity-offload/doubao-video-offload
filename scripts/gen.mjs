#!/usr/bin/env node
import fs from 'node:fs';
import { getOrCreateBridgeToken } from '../mcp/token-store.mjs';

const BRIDGE_PORT = Number(process.env.DOUBAO_BRIDGE_PORT || 19225);
const BRIDGE_HOST = '127.0.0.1';

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--')) continue;
    const name = key.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      args[name] = true;
    } else {
      args[name] = next;
      i += 1;
    }
  }
  return args;
}

async function main() {
  const opts = parseArgs(process.argv);
  const token = getOrCreateBridgeToken();

  let toolName = 'generate_video_doubao';
  let toolArgs = {};

  if (opts.status) {
    toolName = 'get_doubao_status';
    toolArgs = { probeDom: Boolean(opts.probeDom) };
  } else if (opts.jsonFile) {
    toolArgs = JSON.parse(fs.readFileSync(opts.jsonFile, 'utf8'));
  } else {
    if (!opts.prompt || !opts.outputPath) {
      console.error(
        'Usage: node gen.mjs --prompt "..." --outputPath "d:/path/out.mp4" [--model "Seedance 2.0 Mini"] [--aspectRatio 16:9] [--duration 4] [--firstFrame "d:/a.png"] [--lastFrame "d:/b.png"] [--ref "d:/r1.png,d:/r2.png"] [--newChat true|false] [--dryRun] [--timeoutMs 300000]',
      );
      process.exit(1);
    }
    toolArgs = {
      prompt: String(opts.prompt),
      outputPath: String(opts.outputPath),
      model: opts.model || 'Seedance 2.0 Mini',
      aspectRatio: opts.aspectRatio || '16:9',
      duration: opts.duration !== undefined ? Number(opts.duration) : 4,
      newChat: opts.newChat === undefined ? true : String(opts.newChat).toLowerCase() !== 'false',
      dryRun: Boolean(opts.dryRun),
      timeoutMs: Number(opts.timeoutMs || 300000),
    };
    if (opts.firstFrame) toolArgs.firstFrameImagePath = String(opts.firstFrame);
    if (opts.lastFrame) toolArgs.lastFrameImagePath = String(opts.lastFrame);
    if (opts.ref) {
      toolArgs.referenceImagePaths = String(opts.ref)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }

  const res = await fetch(`http://${BRIDGE_HOST}:${BRIDGE_PORT}/rpc`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-bridge-token': token,
    },
    body: JSON.stringify({ toolName, args: toolArgs }),
    signal: AbortSignal.timeout(Number(toolArgs.timeoutMs || 300000) + 60000),
  });

  const body = await res.json();
  if (!res.ok || body.isError) {
    console.error(body.error || `Bridge RPC failed (${res.status})`);
    process.exit(1);
  }
  console.log(body.text);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
