param(
  [string]$TargetDir = ''
)

$ErrorActionPreference = 'Stop'

$PluginDir = if ($TargetDir) {
  $TargetDir
} else {
  Join-Path $env:USERPROFILE '.gemini\config\plugins\doubao-video-offload'
}
$ExtDir = Join-Path $PluginDir 'extension'

$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $NodeCmd) {
  Write-Error 'Node.js not found. Please install Node.js 22.4+ (https://nodejs.org/) first.'
}

$NodeVer = (node -v).Trim()
Write-Host "Detected Node.js: $NodeVer"

New-Item -ItemType Directory -Path (Split-Path $PluginDir -Parent) -Force | Out-Null

$LocalSource = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$ResolvedSrc = (Resolve-Path $LocalSource).Path
$ResolvedDst = if (Test-Path $PluginDir) { (Resolve-Path $PluginDir).Path } else { $PluginDir }

if ($ResolvedSrc -ieq $ResolvedDst) {
  Write-Host "Already in target plugin directory: $PluginDir"
} else {
  Write-Host "Installing plugin files to $PluginDir ..."
  if (Test-Path $PluginDir) {
    Remove-Item -Recurse -Force $PluginDir
  }
  New-Item -ItemType Directory -Path $PluginDir -Force | Out-Null
  Get-ChildItem -Path $LocalSource -Force |
    Where-Object { $_.Name -notin @('.git', 'node_modules') } |
    Copy-Item -Destination $PluginDir -Recurse -Force
}

Write-Host 'Running zero-dependency self-check (scripts/check.mjs)...'
node (Join-Path $PluginDir 'scripts\check.mjs')
if ($LASTEXITCODE -ne 0) {
  Write-Error 'Self-check failed. Please ensure Node.js 22.4+ is installed.'
}

try {
  Set-Clipboard -Value $ExtDir
  $ClipHint = ' (copied to clipboard — press Ctrl+V in the folder picker)'
} catch {
  $ClipHint = ''
}

Write-Host ''
Write-Host '============================================================'
Write-Host 'Doubao Video Offload installed & verified!'
Write-Host '============================================================'
Write-Host '1. Restart Antigravity (or enable Doubao Video Offload in Plugins).'
Write-Host '2. Open edge://extensions or chrome://extensions -> enable Developer mode -> Load unpacked:'
Write-Host "   $ExtDir$ClipHint"
Write-Host '3. Open https://www.doubao.com/chat/'
Write-Host '   and confirm the green "豆包视频外脑 [Seedance 2.0 Mini] 就绪" island appears at the bottom-right.'
Write-Host '============================================================'
