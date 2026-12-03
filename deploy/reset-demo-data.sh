#!/usr/bin/env bash
# 演示前重置运行数据：备份当前运行库，删除后由服务启动时从 db.json 重新复制种子。
# 保留：auth.runtime.json（账号密码散列，演示账号不变）
# 用法：sudo bash reset-demo-data.sh
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/shiguang/app}"
DATA_DIR="${DATA_DIR:-/opt/shiguang/data}"
SERVICE="${SERVICE:-shiguang}"
PORT="${PORT:-8080}"
STAMP="$(date +%Y%m%d-%H%M%S)"

[ "$(id -u)" -eq 0 ] || { echo "请用 root 运行：sudo bash $0"; exit 1; }

echo "[1/4] 停止服务 ${SERVICE}"
systemctl stop "$SERVICE" 2>/dev/null || true

echo "[2/4] 备份并移除运行库"
if [ -f "${DATA_DIR}/db.runtime.json" ]; then
  cp -a "${DATA_DIR}/db.runtime.json" "${DATA_DIR}/db.runtime.backup-${STAMP}.json"
  rm -f "${DATA_DIR}/db.runtime.json"
  echo "  已备份：${DATA_DIR}/db.runtime.backup-${STAMP}.json"
else
  echo "  未发现运行库，跳过"
fi

echo "[3/4] 启动服务（自动从 db.json 复制 2 笔演示订单）"
systemctl start "$SERVICE"
HEALTH=""
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then HEALTH=ok; break; fi
  sleep 1
done
if [ -z "$HEALTH" ]; then
  echo "服务 30 秒内未就绪，请查看：journalctl -u ${SERVICE} -n 80 --no-pager" >&2
  exit 1
fi

echo "[4/4] 校验"
curl -fsS "http://127.0.0.1:${PORT}/api/health"; echo
FILE="${DATA_DIR}/db.runtime.json" node -e "const fs=require('fs');const d=JSON.parse(fs.readFileSync(process.env.FILE,'utf8'));console.log('当前订单数：'+d.orders.length);console.log('订单状态：'+d.orders.map(o=>o.id+'='+o.status).join(', '));"
echo "完成。服务重启后需要重新登录演示账号（账号密码不变）。"
