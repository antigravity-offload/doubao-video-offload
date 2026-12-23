# doubao-video-offload

零依赖 Antigravity 插件 + Chrome MV3 扩展 + 本地 MCP 桥接，复用你已登录的豆包网页端（`https://www.doubao.com/chat/`）每日免费额度生成视频，并直接落盘为本地 `.mp4`。

默认使用免费额度友好的参数：
- **模型**：`Seedance 2.0 Mini`（也支持切换 `Seedance 2.0 Fast` 等选项）
- **比例**：`16:9`（支持 `自动` / `3:4` / `4:3` / `9:16` / `16:9` / `1:1` / `21:9`）
- **时长**：`4s`（支持 `4s` – `15s`）

端口隔离：`127.0.0.1:19225`（不与 `gemini-web-offload:19223` 或 `aistudio-image-offload:19224` 冲突）。

## 快速安装

1. 运行自检：`node scripts/check.mjs`（要求 Node.js `>=22.4.0`）。
2. Windows 下可直接双击 `一键安装.bat` 或运行 `install.ps1`。
3. 在 Chrome / Edge 打开 `chrome://extensions`（`edge://extensions`）→ 开启 **开发者模式** → **加载已解压的扩展程序** → 选择：
   `%USERPROFILE%\.gemini\config\plugins\doubao-video-offload\extension`
4. 打开 `https://www.doubao.com/chat/`，确认右下角出现绿色浮岛 **`豆包视频外脑 [Seedance 2.0 Mini] 就绪`**。
5. 重启 Antigravity 启用 MCP 工具 `get_doubao_status` 和 `generate_video_doubao`。

## CLI 回退用法

```powershell
node "$env:USERPROFILE\.gemini\config\plugins\doubao-video-offload\scripts\gen.mjs" --status --probeDom
node "$env:USERPROFILE\.gemini\config\plugins\doubao-video-offload\scripts\gen.mjs" --prompt "..." --outputPath "d:\tmp\idle-raw.mp4" --firstFrame "d:\tmp\idle-first.png"
```
