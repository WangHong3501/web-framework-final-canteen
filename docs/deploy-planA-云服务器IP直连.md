# 方案 A：云服务器 + 公网 IP 直连部署（食光校园）

> 目标：让外网能直接打开 `http://<公网IP>:8080/#/login`，页面和 `/api` 同源，登录、菜单、下单、商家通知、取餐评价整条动线可用。
> 适用范围：Ubuntu 20.04 / 22.04 / 24.04，2 核 2G、20G 系统盘的任意云服务器（阿里云 ECS、腾讯云 CVM、轻量应用服务器均可）。
> 不需要域名，不需要备案，不需要 HTTPS。预计 15—30 分钟。

---

## 0. 为什么不是只传 dist

本项目的接口是 `web/server/index.cjs`（json-server + 会话），必须有一个常驻 Node 进程；而且代码没有开跨域，前端和 `/api` 必须在**同一个 `IP:端口`** 下。`server/serve.cjs` 正是为此写的：一个进程同时提供 `dist` 静态页面和 `/api`。

所以最终结构是：

```text
浏览器 ──► http://公网IP:8080/        → dist/index.html + assets
                http://公网IP:8080/api/* → server/index.cjs（登录、菜品、订单、评价）

服务器上跑：node server/serve.cjs   （HOST=0.0.0.0，PORT=8080）
数据落在：  /opt/shiguang/data/db.runtime.json、auth.runtime.json
```

---

## 1. 买服务器、开端口

1. 任选一家云厂商，买 **2 核 2G / Ubuntu 22.04** 的机器，分配**公网 IP**。
2. 到控制台的**安全组 / 防火墙**里添加两条入方向规则：

| 端口 | 用途 | 来源 |
| --- | --- | --- |
| 22 | SSH 登录 | 0.0.0.0/0（或你的校园 IP） |
| 8080 | 答辩访问 | 0.0.0.0/0 |

> 阿里云 ECS：网络与安全 → 安全组 → 配置规则 → 入方向。腾讯云 CVM：防火墙 → 添加规则。轻量应用服务器：防火墙页面。

3. 记下**公网 IP**（不是内网 IP），后面所有 `<公网IP>` 都替换成它。

---

## 2. 连接服务器

Windows 10/11 自带 SSH，打开 PowerShell 或 CMD：

```powershell
ssh root@<公网IP>
```

首次连接输入 `yes`，再输入服务器密码（或使用云厂商的网页终端 / 密钥）。看到 `root@...:~#` 即成功。

---

## 3. 方式一（推荐）：一键脚本

在 **Windows 本机**的仓库根目录执行（把公网 IP 换成你的）：

```powershell
scp deploy/install-server.sh root@<公网IP>:/root/install-server.sh
ssh root@<公网IP> "bash /root/install-server.sh"
```

脚本会自动完成：

1. 安装 `curl / xz-utils / git`；
2. 从国内镜像安装 Node.js 22.23.2（如果服务器已有符合要求的 Node 就复用）；
3. 创建系统用户 `shiguang`、目录 `/opt/shiguang/{app,data}`，配置 npm 国内镜像；
4. `git clone` 仓库到 `/opt/shiguang/app`，`npm ci` 并 `npm run build`；
5. 写入并启动 systemd 服务 `shiguang`（`HOST=0.0.0.0 PORT=8080 DB_FILE=/opt/shiguang/data/db.runtime.json`）；
6. 放行 ufw 端口（如果启用了 ufw），自检 `/api/health`，打印访问地址。

看到 `部署完成` 后，**回到云控制台确认安全组已放行 8080**，浏览器打开：

```text
http://<公网IP>:8080/#/login
```

学生账号 `32605150621 / Shiguang@2026`，商家账号 `merchant01 / Shiguang@2026`。

---

## 4. 方式二：手工命令（脚本失败时照这个逐条执行）

```bash
# 1) 依赖
apt update && apt install -y curl xz-utils git

# 2) Node 22（国内镜像；已有 20.19+ / 22.12+ 可跳过）
curl -fL -o /tmp/node.tar.xz https://npmmirror.com/mirrors/node/v22.23.2/node-v22.23.2-linux-x64.tar.xz
tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1
node -v && npm -v

# 3) 运行用户与目录
useradd --system --create-home --shell /usr/sbin/nologin shiguang
mkdir -p /opt/shiguang/data
git clone --depth 1 https://github.com/WangHong3501/web-framework-final-canteen.git /opt/shiguang/app
chown -R shiguang:shiguang /opt/shiguang
echo "registry=https://registry.npmmirror.com" > /home/shiguang/.npmrc
chown shiguang:shiguang /home/shiguang/.npmrc

# 4) 构建
sudo -u shiguang -H bash -lc 'cd /opt/shiguang/app/web && npm ci && npm run build'

# 5) systemd 服务（整段复制执行）
cat > /etc/systemd/system/shiguang.service <<'EOF'
[Unit]
Description=Shiguang Campus Canteen (dist + /api)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=shiguang
Group=shiguang
WorkingDirectory=/opt/shiguang/app/web
Environment=HOST=0.0.0.0
Environment=PORT=8080
Environment=DB_FILE=/opt/shiguang/data/db.runtime.json
Environment=NODE_ENV=production
ExecStart=/usr/local/bin/node server/serve.cjs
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
systemctl enable --now shiguang
systemctl status shiguang --no-pager

# 6) 本机自检
curl -i http://127.0.0.1:8080/api/health
```

> `ExecStart` 的 Node 路径以 `command -v node` 为准：手工装的在 `/usr/local/bin/node`，apt 装的在 `/usr/bin/node`。

---

## 5. 方式三：服务器访问 GitHub 太慢 / 内存不够构建

适合国内网络拉 GitHub 慢，或 1G 内存构建会 OOM 的情况：**在 Windows 本机构建，只把产物传上去**。

**第 1 步：服务器只装运行环境，不克隆代码**（Windows 上执行）：

```powershell
scp deploy/install-server.sh root@<公网IP>:/root/install-server.sh
ssh root@<公网IP> "SKIP_CLONE=1 bash /root/install-server.sh"
```

**第 2 步：本机构建并上传**（Windows 仓库根目录执行）：

```powershell
powershell -ExecutionPolicy Bypass -File deploy\upload-dist.ps1 -Server <公网IP>
```

脚本会 `npm ci` + `npm run build`，然后把 `dist/、server/、src/、db.json、package.json、package-lock.json` 传到 `/opt/shiguang/app/web/`，在服务器装生产依赖并重启服务。

> 注意：`server/` 启动时会读取 `web/src/shared/dish-taxonomy.json`，所以必须连 `src/` 一起上传，只传 `dist` 和 `server` 会报 `Cannot find module '../src/shared/dish-taxonomy.json'`。

如果服务器还没装过 Node，先按方式一/二装好 Node（或直接跑一次 `SKIP_CLONE=1` 的安装脚本，它会装 Node）。

---

## 6. 验收（外网 + 手机）

在**你自己的电脑**（不是服务器）上执行：

```powershell
curl -i http://<公网IP>:8080/api/health   # 200，{"status":"ok"}
curl -i http://<公网IP>:8080/             # 200，text/html
curl -i http://<公网IP>:8080/api/dishes   # 401（未登录被拒，正常）
```

浏览器 / 手机移动网络走一遍：

1. 打开 `http://<公网IP>:8080/#/login`，用学生账号登录；
2. 菜单筛选、加菜，刷新后餐车还在；
3. 提交订单，出现取餐码；
4. 无痕窗口用商家账号登录，订单工作台「通知取餐」；
5. 学生「我已取餐」并打星；
6. 手机 4G 打开同一地址，进 `#/mobile` 走加购与结算。

全部通过，T7 的「线上地址可访问 + 核心动线走通」就有证据了。

---

## 7. 日常操作

| 操作 | 命令 |
| --- | --- |
| 看状态 | `systemctl status shiguang` |
| 看日志 | `journalctl -u shiguang -f` |
| 重启 | `systemctl restart shiguang` |
| 更新代码（方式一部署的） | `bash /root/install-server.sh`（自动 pull + 构建 + 重启） |
| 更新代码（方式三部署的） | 在 Windows 重跑 `deploy\upload-dist.ps1` |
| 恢复演示数据 | 见 7.1（`deploy/reset-demo-data.sh`） |
| 备份数据 | `cp -r /opt/shiguang/data /root/shiguang-data-backup` |

> 重启后需要重新登录：会话存在 Node 进程内存里，这是设计如此，答辩时如被问到可以直说。
> `/opt/shiguang/data/auth.runtime.json` 存的是密码散列；删掉它，所有账号会恢复默认演示密码。

### 7.1 演示前重置订单数据（本地 / 公网）

演示库只保留 **2 笔种子订单**：`SG20261119001`（备餐中，商家演示用）和 `SG20261118002`（已完成，学生评价演示用）。截图、联调、试玩会不断累积新订单，演示前建议清零，避免订单列表过长、状态混乱。

**本地（Windows）**

```powershell
powershell -ExecutionPolicy Bypass -File deploy\reset-local-demo.ps1
```

脚本会把 `web/.local/final-demo/db.runtime.json` 和 `web/.local/db.runtime.json` 备份后移除；重新执行 `npm run dev` 时会从 `web/db.json` 复制 2 笔种子订单。注意先停掉开发服务再执行。

**公网服务器**

```powershell
scp deploy/reset-demo-data.sh root@<公网IP>:/root/
ssh root@<公网IP> "sudo bash /root/reset-demo-data.sh"
```

脚本会：停服务 → 备份运行库 → 删除 `db.runtime.json` → 启动服务（自动复制种子）→ 打印订单数与健康检查结果。

不想传脚本时，也可以直接在服务器终端执行：

```bash
sudo systemctl stop shiguang
sudo cp -a /opt/shiguang/data/db.runtime.json "/opt/shiguang/data/db.runtime.backup-$(date +%F-%H%M).json"
sudo rm -f /opt/shiguang/data/db.runtime.json
sudo systemctl start shiguang
sleep 2 && curl -fsS http://127.0.0.1:8080/api/health
```

重置只清空订单、评价等运行数据，保留 `auth.runtime.json`（演示账号密码不变）；服务重启后需重新登录。

### 如果 8080 被校园网/公司网拦截

有些网络只允许 80/443 出站。两种处理：

**做法一：服务直接改用 80 端口**（推荐用 systemd 的 drop-in，不改原文件）

```bash
systemctl edit shiguang
```

在打开的编辑器里写入下面几行（nano 按 Ctrl+O 保存、回车确认，Ctrl+X 退出）：

```ini
[Service]
Environment=PORT=80
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
```

然后：

```bash
systemctl daemon-reload
systemctl restart shiguang
curl -fsS http://127.0.0.1/api/health
```

安全组放行 80，访问 `http://<公网IP>/#/login`。

**做法二：保留 8080，用 Nginx 在 80 反代**（`deploy/nginx.conf` 已备，把 `/api/` 指到 `127.0.0.1:8080/api/`，静态指到 `dist`）。

---

## 8. 常见问题

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 浏览器一直转圈 / 连接超时 | 安全组没放行 8080，或 ufw 拦截 | 云控制台加入方向 8080；服务器执行 `ufw allow 8080/tcp` |
| 能打开但 `/api/health` 502 / 500 | 服务没起来 | `journalctl -u shiguang -n 80 --no-pager` 看报错 |
| 服务起不来，日志提示缺 `dist/index.html` | 没构建或上传 | 方式一重跑脚本；方式三重新上传 |
| 服务起不来，提示 `Cannot find module '../src/shared/dish-taxonomy.json'` | 上传时漏了 `src/` | 重新运行上传脚本（已包含 `src`），或手动把 `web/src` 传到服务器 |
| `EADDRINUSE` 端口被占用 | 已有别的进程占 8080 | `ss -lntp \| grep 8080`，杀掉旧进程或改 `PORT=8081` 后重跑 |
| 登录成功后马上又回登录页 | 服务重启过，内存会话失效 | 重新登录；答辩前先自己访问一次预热 |
| `npm ci` 很慢或失败 | 默认 registry 在国外 | 脚本已用 npmmirror；手工执行时加 `--registry=https://registry.npmmirror.com` |
| 1G 内存构建失败（Killed） | Vite 构建内存不足 | 加 2G swap，或改用方式三在本地构建 |
| 电脑能开、手机打不开 | 手机网络限制 HTTP 端口 | 换浏览器/换网络；确认安全组；必要时用 80 端口 + Nginx 反代（`deploy/nginx.conf` 已备） |
| 页面能开但图片 404 | 上传时漏了 `dist` 里的 images | 重新完整上传 `dist`，确认 `dist/images` 存在 |

---

## 9. 答辩当天检查清单

- [ ] 服务器处于运行状态（云控制台确认），服务 `active (running)`
- [ ] 出门前用**手机移动网络**打开一次 `http://<公网IP>:8080/#/login`（预热 + 确认端口没被校园网拦）
- [ ] 学生、商家账号各登录一次，确认订单列表正常
- [ ] 演示前不要重启服务（重启会让所有登录失效）
- [ ] 把地址和截图存到手机/PPT，防止现场网络问题
- [ ] README「复验与部署」与实验报告「线上部署」一栏，把「公网地址待登记」改成实际地址与日期

---

## 10. 安全与已知限制（答辩时如实说明）

- 本方案是 **HTTP 明文**，密码在传输中不加密，只适合课程演示，**不要使用真实密码**。
- 接口是课程演示级的 json-server 扩展服务，没有数据库、限流、HTTPS 和备份机制。
- 会话保存在 Node 内存里：重启服务就会退出登录，多台服务器之间不共享会话。
- 公网地址只证明「静态页面 + API 同源可用」，不把它描述成生产级部署。
