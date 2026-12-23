#!/usr/bin/env bash
set -euo pipefail

PLUGIN_DIR="${1:-$HOME/.gemini/config/plugins/doubao-video-offload}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js 22.4+ is required (https://nodejs.org/)." >&2
  exit 1
fi

echo "Detected Node.js: $(node -v)"
mkdir -p "$(dirname "$PLUGIN_DIR")"

if [ "$SCRIPT_DIR" != "$PLUGIN_DIR" ]; then
  rm -rf "$PLUGIN_DIR"
  mkdir -p "$PLUGIN_DIR"
  cp -R "$SCRIPT_DIR"/. "$PLUGIN_DIR"/
  rm -rf "$PLUGIN_DIR/.git" "$PLUGIN_DIR/node_modules"
fi

echo "Running self-check..."
node "$PLUGIN_DIR/scripts/check.mjs"

echo ""
echo "============================================================"
echo "Doubao Video Offload installed & verified!"
echo "1. Restart Antigravity."
echo "2. Load unpacked extension in chrome://extensions or edge://extensions:"
echo "   $PLUGIN_DIR/extension"
echo "3. Open https://www.doubao.com/chat/"
echo "============================================================"
