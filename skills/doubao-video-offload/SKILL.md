---
name: doubao-video-offload
description: >-
  Generate videos using your logged-in Doubao Web tab (www.doubao.com/chat/,
  Seedance 2.0 Mini / Fast) via the zero-dependency Chrome MV3 extension + MCP
  bridge, with aspect ratio, duration (4s-15s), first/last frame upload, and
  direct MP4 disk save.
---

# Doubao Video Offload Playbook

## 1. First-Time Setup Checklist

1. Enable **Doubao Video Offload** in Antigravity Customizations / Plugins (or restart Antigravity once after installing).
2. In your main Chrome / Edge browser (already logged into Doubao), open `chrome://extensions` (`edge://extensions`).
3. Enable **Developer mode** → click **Load unpacked** → select:
   - Windows: `%USERPROFILE%\.gemini\config\plugins\doubao-video-offload\extension`
   - macOS / Linux: `~/.gemini/config/plugins/doubao-video-offload/extension`
4. Open or refresh `https://www.doubao.com/chat/` and confirm the green **`豆包视频外脑 [Seedance 2.0 Mini] 就绪`** island appears at the bottom-right corner.
5. Call `get_doubao_status({ probeDom: true })` to verify connectivity and inspect live video generation controls.

## 2. Generating Videos (`generate_video_doubao`)

Pass:
- `prompt`: clear motion/camera/background description
- `outputPath`: absolute path ending in `.mp4`
- `model`: defaults to `"Seedance 2.0 Mini"` (also supports `"Seedance 2.0 Fast"`, `"Seedance 2.0"`, `"Seedance 2.5 Flash"`, `"Seedance 2.5"`, `"Seedance 2.6 Flash"`, `"Seedance 2.6"`)
- `aspectRatio`: `"16:9"` (default), `"9:16"`, `"4:3"`, `"3:4"`, `"1:1"`, `"21:9"`, `"自动"` (`"Auto"`)
- `duration`: `4` to `15` seconds (default: `4`)
- `firstFrameImagePath`: optional absolute path to a first-frame / keyframe PNG/JPG/WebP
- `lastFrameImagePath`: optional absolute path to a last-frame PNG/JPG/WebP
- `referenceImagePaths`: optional array of extra reference image paths
- `newChat`: `true` for a fresh Doubao chat (default), `false` to reuse the active thread
- `timeoutMs`: optional timeout in ms (`30000`–`600000`, default `300000`)

## 3. CLI Fallback

When the MCP server is not enabled in the current session, run:
```powershell
node "$env:USERPROFILE\.gemini\config\plugins\doubao-video-offload\scripts\gen.mjs" --status --probeDom
node "$env:USERPROFILE\.gemini\config\plugins\doubao-video-offload\scripts\gen.mjs" --prompt "..." --outputPath "d:\path\out.mp4" --model "Seedance 2.0 Mini" --aspectRatio "16:9" --duration 4 --firstFrame "d:\path\first.png"
```

## 4. Safety Rules

- Never attempt to bypass login dialogs, quota limits, or slider/CAPTCHA checks.
- If a download URL returns 401/403 or `warnings` reports a missed selector, run `get_doubao_status({ probeDom: true })` to inspect live DOM elements and refine `extension/content.js`.
