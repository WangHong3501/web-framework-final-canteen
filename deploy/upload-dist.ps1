<#
  食光校园 · 方案 A 备选脚本
  用途：服务器访问 GitHub 慢、或内存小不适合在服务器上构建时，
        在 Windows 本机构建，再用 scp 把 dist / server / db.json 上传到服务器。
  前置：服务器已执行过 SKIP_CLONE=1 的 install-server.sh（建好 Node、用户、目录和 systemd 服务）。
  用法：powershell -ExecutionPolicy Bypass -File deploy\upload-dist.ps1 -Server 1.2.3.4
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Server,
  [string]$User = 'root',
  [int]$Port = 22,
  [string]$RemoteDir = '/opt/shiguang/app',
  [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$webDir = Join-Path $repoRoot 'web'
$target = "$User@$Server"

Write-Host "[1/5] 本地构建前端" -ForegroundColor Green
if (-not $SkipBuild) {
  Push-Location $webDir
  try {
    npm ci
    if ($LASTEXITCODE -ne 0) { throw 'npm ci 失败，请检查网络或改用 npm 镜像' }
    npm run build
    if ($LASTEXITCODE -ne 0) { throw 'npm run build 失败' }
  } finally {
    Pop-Location
  }
}
if (-not (Test-Path (Join-Path $webDir 'dist\index.html'))) {
  throw '未找到 web\dist\index.html，请先执行构建'
}

Write-Host "[2/5] 在服务器创建目录" -ForegroundColor Green
ssh -p $Port $target "mkdir -p '$RemoteDir/web' '$RemoteDir/data'"

Write-Host "[3/5] 上传 dist / server / src / db.json / package 文件" -ForegroundColor Green
Push-Location $webDir
try {
  scp -P $Port -r dist server src db.json package.json package-lock.json "${target}:$RemoteDir/web/"
  if ($LASTEXITCODE -ne 0) { throw 'scp 上传失败：请检查网络、密码、端口和目录权限' }
} finally {
  Pop-Location
}

Write-Host "[4/5] 在服务器安装生产依赖" -ForegroundColor Green
ssh -p $Port $target "cd '$RemoteDir/web' && npm ci --omit=dev --registry=https://registry.npmmirror.com"
if ($LASTEXITCODE -ne 0) { throw '服务器 npm ci 失败，请确认服务器已装 Node 22' }

Write-Host "[5/5] 重启服务并自检" -ForegroundColor Green
ssh -p $Port $target "chown -R shiguang:shiguang '$RemoteDir' 2>/dev/null; systemctl restart shiguang; sleep 2; systemctl --no-pager --lines=8 status shiguang; echo '--- health ---'; curl -fsS http://127.0.0.1:8080/api/health"

Write-Host ""
Write-Host "完成。请确认云安全组已放行 TCP 8080，然后访问：" -ForegroundColor Green
Write-Host "  http://${Server}:8080/#/login" -ForegroundColor Cyan
