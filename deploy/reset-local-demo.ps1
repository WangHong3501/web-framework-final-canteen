# 演示前重置本地运行数据（Windows）
# 作用：把 web/.local 下的运行库备份后移除，下次 npm run dev 会自动从 web/db.json
#       复制 2 笔演示订单（1 笔备餐中 + 1 笔已完成）。
# 用法：powershell -ExecutionPolicy Bypass -File deploy\reset-local-demo.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$targets = @(
  (Join-Path $root 'web\.local\final-demo\db.runtime.json'),
  (Join-Path $root 'web\.local\db.runtime.json')
)
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
foreach ($t in $targets) {
  if (Test-Path -LiteralPath $t) {
    $bak = "$t.bak-$stamp"
    Move-Item -LiteralPath $t -Destination $bak -Force
    Write-Host "已备份: $bak"
  } else {
    Write-Host "不存在，跳过: $t"
  }
}
Write-Host ""
Write-Host "完成。重新运行 npm run dev 后，学生订单列表会回到 2 笔演示订单。" -ForegroundColor Green
Write-Host "提示：如果开发服务还开着，请先 Ctrl+C 停掉再重启。" -ForegroundColor Yellow
