import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const STATE_DIR =
  process.env.DOUBAO_OFFLOAD_DIR || path.join(os.homedir(), '.doubao-video-offload');
export const BRIDGE_TOKEN_PATH = path.join(STATE_DIR, 'bridge-token');

export function getOrCreateBridgeToken() {
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  if (fs.existsSync(BRIDGE_TOKEN_PATH)) {
    const existing = fs.readFileSync(BRIDGE_TOKEN_PATH, 'utf8').trim();
    if (existing.length >= 24) return existing;
  }
  const token = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(BRIDGE_TOKEN_PATH, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  return token;
}
