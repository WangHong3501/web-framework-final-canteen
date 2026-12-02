#!/usr/bin/env bash
# ============================================================
# 食光校园 · 方案 A：云服务器（公网 IP + 端口）一键部署
# 适用：Ubuntu 20.04 / 22.04 / 24.04（Debian 系）
# 用法：sudo bash install-server.sh
# 可选环境变量：
#   PORT=8080                 对外端口
#   APP_DIR=/opt/shiguang/app 代码目录
#   DATA_DIR=/opt/shiguang/data 数据目录（订单库、密码散列）
#   SKIP_CLONE=1              不访问 GitHub（配合 Windows 的 upload-dist.ps1 上传）
# ============================================================
set -euo pipefail

PORT="${PORT:-8080}"
APP_DIR="${APP_DIR:-/opt/shiguang/app}"
DATA_DIR="${DATA_DIR:-/opt/shiguang/data}"
REPO_URL="${REPO_URL:-https://github.com/WangHong3501/web-framework-final-canteen.git}"
NODE_VERSION="${NODE_VERSION:-22.23.2}"
NODE_MIRROR="${NODE_MIRROR:-https://npmmirror.com/mirrors/node}"
NPM_REGISTRY="${NPM_REGISTRY:-https://registry.npmmirror.com}"
SERVICE_USER="${SERVICE_USER:-shiguang}"
SKIP_CLONE="${SKIP_CLONE:-0}"

log()  { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m[注意] %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31m[失败] %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "请用 root 运行：sudo bash install-server.sh"
case "$APP_DIR" in "/"|"") die "APP_DIR 不能是根目录" ;; esac
case "$PORT" in ""|*[!0-9]*) die "PORT 必须是数字" ;; esac

log "1/7 安装基础依赖（curl / xz / git）"
if command -v apt-get >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y
  apt-get install -y curl xz-utils git ca-certificates
else
  die "当前系统不是 Debian/Ubuntu。请改用文档里的手工命令，或换成 Ubuntu 镜像。"
fi

log "2/7 检查 Node.js（需要 20.19+ 或 22.12+）"
node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  node -e 'const v=process.versions.node.split(".").map(Number);const ok=(v[0]===20&&v[1]>=19)||(v[0]===22&&(v[1]>12||(v[1]===12&&v[2]>=0)))||(v[0]>22);process.exit(ok?0:1)'
}
if ! node_ok; then
  case "$(uname -m)" in
    x86_64)          NODE_ARCH=x64 ;;
    aarch64|arm64)   NODE_ARCH=arm64 ;;
    *)               die "不支持的 CPU 架构：$(uname -m)" ;;
  esac
  NODE_TARBALL="node-v${NODE_VERSION}-linux-${NODE_ARCH}.tar.xz"
  log "从国内镜像下载 Node.js v${NODE_VERSION}（${NODE_ARCH}）"
  curl -fL --retry 3 -o "/tmp/${NODE_TARBALL}" "${NODE_MIRROR}/v${NODE_VERSION}/${NODE_TARBALL}"
  tar -xJf "/tmp/${NODE_TARBALL}" -C /usr/local --strip-components=1
  rm -f "/tmp/${NODE_TARBALL}"
  hash -r 2>/dev/null || true
fi
if [ -x /usr/local/bin/node ]; then NODE_BIN=/usr/local/bin/node; else NODE_BIN="$(command -v node)"; fi
log "Node: $("$NODE_BIN" -v)　npm: $(npm -v)"

log "3/7 创建运行用户与数据目录"
if ! id "$SERVICE_USER" >/dev/null 2>&1; then
  useradd --system --create-home --shell /usr/sbin/nologin "$SERVICE_USER"
fi
HOME_DIR="/home/${SERVICE_USER}"
mkdir -p "$APP_DIR" "$DATA_DIR"
chown -R "${SERVICE_USER}:${SERVICE_USER}" "$APP_DIR" "$DATA_DIR"
printf 'registry=%s\n' "$NPM_REGISTRY" > "${HOME_DIR}/.npmrc"
chown "${SERVICE_USER}:${SERVICE_USER}" "${HOME_DIR}/.npmrc"

log "4/7 获取项目代码"
if [ "$SKIP_CLONE" = "1" ]; then
  warn "已设置 SKIP_CLONE=1：跳过 GitHub 克隆，稍后在 Windows 运行 deploy/upload-dist.ps1 上传构建产物"
elif [ -d "${APP_DIR}/.git" ]; then
  git -C "$APP_DIR" pull --ff-only
else
  git clone --depth 1 "$REPO_URL" "$APP_DIR"
fi
chown -R "${SERVICE_USER}:${SERVICE_USER}" "$APP_DIR"

log "5/7 安装依赖并构建前端（首次约 2—5 分钟）"
if [ "$SKIP_CLONE" = "1" ]; then
  warn "跳过构建：等上传脚本执行完会在服务器上安装生产依赖"
else
  runuser -u "$SERVICE_USER" -- env HOME="$HOME_DIR" bash -lc \
    "cd '${APP_DIR}/web' && npm ci --registry='${NPM_REGISTRY}' && npm run build"
fi

log "6/7 写入 systemd 服务"
cat > /etc/systemd/system/shiguang.service <<EOF
[Unit]
Description=Shiguang Campus Canteen (dist + /api)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${SERVICE_USER}
Group=${SERVICE_USER}
WorkingDirectory=${APP_DIR}/web
Environment=HOST=0.0.0.0
Environment=PORT=${PORT}
Environment=DB_FILE=${DATA_DIR}/db.runtime.json
Environment=NODE_ENV=production
ExecStart=${NODE_BIN} server/serve.cjs
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable shiguang >/dev/null 2>&1 || true

if [ "$SKIP_CLONE" = "1" ]; then
  warn "服务单元已就绪，但还没有 dist。请回到 Windows 执行："
  warn "  powershell -ExecutionPolicy Bypass -File deploy\\upload-dist.ps1 -Server <公网IP>"
  exit 0
fi

systemctl restart shiguang

log "7/7 放行端口并自检"
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
  ufw allow "${PORT}/tcp" >/dev/null 2>&1 || true
  log "已执行 ufw allow ${PORT}/tcp"
fi

HEALTH=""
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then HEALTH=ok; break; fi
  sleep 1
done
if [ -z "$HEALTH" ]; then
  warn "服务 30 秒内未就绪，请执行：journalctl -u shiguang -n 80 --no-pager"
  exit 1
fi

PUBLIC_IP="$(curl -fsS --max-time 5 https://ifconfig.me 2>/dev/null || true)"
if [ -z "$PUBLIC_IP" ]; then
  PUBLIC_IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
fi

printf '\n\033[1;32m部署完成。最后一步：到云服务器控制台的安全组，放行 TCP %s。\033[0m\n' "$PORT"
cat <<EOF

  访问地址： http://${PUBLIC_IP}:${PORT}/#/login
  健康检查： http://${PUBLIC_IP}:${PORT}/api/health
  学生账号： 32605150621 / Shiguang@2026
  商家账号： merchant01 / Shiguang@2026

  数据目录： ${DATA_DIR}
  服务状态： systemctl status shiguang
  实时日志： journalctl -u shiguang -f
  重启服务： systemctl restart shiguang
  重新部署： sudo bash install-server.sh（自动 git pull + 重新构建 + 重启）

  注意：接口会话存在内存里，重启服务后需要重新登录；
        删除 ${DATA_DIR}/db.runtime.json 再重启，可恢复演示种子数据。
EOF
