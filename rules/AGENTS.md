# Doubao Video Offload Rules

## 1. When to Use `generate_video_doubao`

- Whenever the user asks to generate videos using **豆包 (Doubao Web)**, **Seedance 2.0 Mini / Fast**, or needs automated image-to-video / text-to-video via the logged-in `https://www.doubao.com/chat/` tab, call `generate_video_doubao` from the `doubao-video-offload-bridge` MCP server.
- Default to free-quota friendly settings unless the user asks otherwise:
  - `model: "Seedance 2.0 Mini"`
  - `aspectRatio: "16:9"`
  - `duration: 4`
- If `generate_video_doubao` is not enabled in the current session's MCP tool list (`0 tools enabled`), automatically fall back to running the plugin's local bridge CLI:
  - Windows PowerShell: `node "$env:USERPROFILE\.gemini\config\plugins\doubao-video-offload\scripts\gen.mjs" --prompt "..." --outputPath "..." --model "Seedance 2.0 Mini" --aspectRatio "16:9" --duration 4 --firstFrame "..."`
  - macOS / Linux: `node "$HOME/.gemini/config/plugins/doubao-video-offload/scripts/gen.mjs" --prompt "..." --outputPath "..." --model "Seedance 2.0 Mini" --aspectRatio "16:9" --duration 4 --firstFrame "..."`
  (or pass `--status --probeDom` to inspect connectivity/DOM).
- Always pass an absolute `outputPath` ending in `.mp4` so the bridge saves the video directly to disk.
- Use `newChat: true` for independent generations and `newChat: false` only when iterating in the same Doubao conversation.

## 2. Onboarding & Diagnostics

- If `generate_video_doubao` or `get_doubao_status` reports `extensionConnected: false`, guide the user to load `%USERPROFILE%\.gemini\config\plugins\doubao-video-offload\extension` (Windows) or `~/.gemini/config/plugins/doubao-video-offload/extension` (macOS/Linux) in `chrome://extensions` (or `edge://extensions`) with Developer mode enabled, open `https://www.doubao.com/chat/`, and confirm the green **`豆包视频外脑 [Seedance 2.0 Mini] 就绪`** island appears at the bottom-right corner.
- If any setting (`videoMode`, `model`, `aspectRatio`, `duration`, `referenceImages`) reports a warning in `warnings` (for example after a Doubao UI update), call `get_doubao_status({ probeDom: true })` to inspect the live DOM controls and patch `extension/content.js`.
- Never attempt to bypass login, quota limits, or CAPTCHA / slider verification; if Doubao asks for manual sign-in or human verification, pause and let the user complete it directly in their browser tab.
