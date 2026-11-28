# 部署与运维指南

本项目是单进程 Node.js 应用，默认使用 SQLite。适合中小流量、单实例部署。若需要多实例/高并发，请先阅读第 10 节。

---

## 1. 生产环境要求

- Linux（推荐 Debian/Ubuntu）或 Windows Server
- Node.js 24 LTS/Current（最低 22.5，存在 `node:sqlite` 实验性警告）
- pnpm 10
- 一个已备案/可公网访问的 HTTPS 域名
- 反向代理（Nginx / Caddy / IIS）
- 已签约支付宝电脑网站支付或手机网站支付的商户应用
- 可被支付宝访问的公网回调地址

磁盘：

- `data/`：SQLite 数据库，必须使用本地磁盘，**不要放在 NFS/SMB/exFAT**；生产建议 ext4/NTFS。
- `logs/`：应用 JSONL 日志，按天分文件。
- `secrets/`：应用私钥、支付宝公钥，权限仅服务账号可读。

---

## 2. 上线前必改配置

```ini
NODE_ENV=production
APP_BASE_URL=https://pay.example.com
PAYMENT_MODE=alipay
TRUST_PROXY=true
ADMIN_PASSWORD=至少16位强密码
SESSION_SECRET=至少32字节随机值
WEBHOOK_SECRET=至少32字节随机值
SESSION_COOKIE_SECURE=true
MERCHANT_NOTIFY_URL=https://api.example.com/payments/alipay/callback
```

生成随机值：

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

支付宝参数见 [ALIPAY_SETUP.md](ALIPAY_SETUP.md)。不要把 `.env`、`secrets/` 提交到 Git。

---

## 3. Linux 部署（systemd + Nginx）

仓库提供可直接改路径使用的样例：[deploy/qingyu-cashier.service](../deploy/qingyu-cashier.service)、[deploy/nginx.conf.example](../deploy/nginx.conf.example)。

### 3.1 安装运行时

```bash
# 以 root 执行；Node 版本以官方仓库当前 24.x 为准
apt update && apt install -y curl ca-certificates
curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
apt install -y nodejs
corepack enable
node --version   # 应 >= 22.5，推荐 24
pnpm --version
```

### 3.2 创建服务账号与目录

```bash
useradd --system --create-home --shell /usr/sbin/nologin qingyu
mkdir -p /opt/qingyu-cashier
chown -R qingyu:qingyu /opt/qingyu-cashier
```

把项目文件（不含 `node_modules`、`.env`、`secrets`）放到 `/opt/qingyu-cashier`，然后：

```bash
cd /opt/qingyu-cashier
sudo -u qingyu pnpm install --prod --frozen-lockfile
sudo -u qingyu cp .env.example .env
sudo -u qingyu node scripts/generate-keys.js
sudo -u qingyu node scripts/init-db.js
sudo chmod 700 secrets
sudo chmod 600 secrets/*.pem .env
```

编辑 `.env`，确保 `APP_BASE_URL` 是公网 HTTPS 域名，填入应用私钥与支付宝公钥路径。

> 仓库的 `.npmrc` 设置了 `node-linker=hoisted`，用于兼容不支持符号链接的 exFAT 工作区；Linux 生产可以保留，也可以删除。

### 3.3 systemd

`/etc/systemd/system/qingyu-cashier.service`：

```ini
[Unit]
Description=Qingyu Alipay Cashier
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=qingyu
Group=qingyu
WorkingDirectory=/opt/qingyu-cashier
EnvironmentFile=/opt/qingyu-cashier/.env
Environment=NODE_ENV=production
Environment=TZ=Asia/Shanghai
ExecStart=/usr/bin/node src/server.js
Restart=on-failure
RestartSec=3
TimeoutStopSec=15
KillSignal=SIGTERM
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/opt/qingyu-cashier/data /opt/qingyu-cashier/logs
UMask=0077

[Install]
WantedBy=multi-user.target
```

启用：

```bash
systemctl daemon-reload
systemctl enable --now qingyu-cashier
systemctl status qingyu-cashier --no-pager
curl -s http://127.0.0.1:3000/healthz
```

如使用别的 Node 路径，`which node` 后修改 `ExecStart`。

### 3.4 Nginx 反向代理 + HTTPS

```nginx
server {
    listen 80;
    server_name pay.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name pay.example.com;

    ssl_certificate     /etc/letsencrypt/live/pay.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/pay.example.com/privkey.pem;

    client_max_body_size 1m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 30s;
        proxy_send_timeout 30s;
    }

    # 支付宝异步通知：不要加 Basic Auth、不要弹人机验证
    location = /api/alipay/notify {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

```bash
nginx -t && systemctl reload nginx
certbot --nginx -d pay.example.com   # 若尚未申请证书
```

验证公网：

```bash
curl -i https://pay.example.com/healthz
```

支付宝回调地址应为：

```text
https://pay.example.com/api/alipay/notify
```

在开放平台/本地用真实支付测试前，确认该地址从公网可达且返回不是 401/403。

---

## 4. Windows Server 部署

### 4.1 安装

- 安装 Node.js 24（勾选 Add to PATH）。
- 以管理员打开 PowerShell，`corepack enable`。
- 将项目放在如 `C:\apps\qingyu-cashier`（**不要放在 exFAT 盘**）。
- 执行：

```powershell
cd C:\apps\qingyu-cashier
pnpm install --prod --frozen-lockfile
Copy-Item .env.example .env
node scripts/generate-keys.js
node scripts/init-db.js
```

配置 `.env` 与支付宝参数。用 IIS 或 Nginx for Windows 做 HTTPS 反向代理到 `127.0.0.1:3000`，并传递 `X-Forwarded-For` / `X-Forwarded-Proto`。

### 4.2 用 NSSM 注册为服务

下载 [NSSM](https://nssm.cc/)，以管理员执行：

```powershell
nssm install QingyuCashier "C:\Program Files\nodejs\node.exe" "src\server.js"
nssm set QingyuCashier AppDirectory "C:\apps\qingyu-cashier"
nssm set QingyuCashier AppStdout "C:\apps\qingyu-cashier\logs\stdout.log"
nssm set QingyuCashier AppStderr "C:\apps\qingyu-cashier\logs\stderr.log"
nssm set QingyuCashier AppRotateFiles 1
nssm set QingyuCashier AppRotateOnline 1
nssm set QingyuCashier Start SERVICE_AUTO_START
nssm start QingyuCashier
```

Windows 防火墙只开放 443（由 IIS/Nginx 监听），不要对公网开放 3000；演示回调接收器的 3100 只允许本机访问。

---

## 5. 首次启动检查

```bash
# 本机
curl -s http://127.0.0.1:3000/healthz

# 公网
curl -I https://pay.example.com/
```

打开后台并登录：

```text
https://pay.example.com/admin
```

检查：

- 后台显示“正式环境”；
- “系统状态”显示支付模式、查单间隔、回调地址；
- 用 0.01 元完成一笔支付；
- 订单详情出现 `payment_queries` 且 `trade_status` 正确；
- “支付宝通知”出现 `verified=1`；
- “回调记录”出现 `success`。

---

## 6. 日志、监控与告警

### 应用日志

`logs/app-YYYY-MM-DD.log`，JSONL，一行一个事件。建议保留 30 天：

```bash
find /opt/qingyu-cashier/logs -name 'app-*.log' -mtime +30 -delete
```

可放入 cron。应用每次追加打开文件，按天分文件，无需 `copytruncate`。

### 健康检查

```bash
curl -fsS https://pay.example.com/healthz
```

返回：

```json
{"ok":true,"mode":"alipay","time":"2026-11-28T03:30:14.597Z"}
```

### 建议告警

- `/healthz` 连续失败；
- `outbound_notifications.status='failed'` 数量 > 0；
- `provider_notifications` 中验签失败在 10 分钟内陡增；
- `orders` 中 pending 且 `expires_at` 已过超过 5 分钟的数量；
- 磁盘使用率、SQLite 文件大小；
- 查单错误率（`payment_queries.error IS NOT NULL`）。

可用 `sql/maintenance.sql` 中的查询接入监控脚本。

---

## 7. 备份与恢复

### 在线备份

```bash
cd /opt/qingyu-cashier
sudo -u qingyu node scripts/backup-db.js
```

使用 `VACUUM INTO` 生成一致性快照到 `data/backups/cashier-YYYY-MM-DDTHH-MM-SS.db`。建议：

- 每天至少一次；
- 备份文件复制到另一台机器/对象存储；
- 保留 14–30 天；
- 同时加密备份 `secrets/` 和 `.env`（不要和数据库放在同一台机器）。

### 恢复

```bash
systemctl stop qingyu-cashier
cp /path/to/backup.db /opt/qingyu-cashier/data/cashier.db
rm -f /opt/qingyu-cashier/data/cashier.db-wal /opt/qingyu-cashier/data/cashier.db-shm
chown qingyu:qingyu /opt/qingyu-cashier/data/cashier.db
systemctl start qingyu-cashier
```

重启后检查订单列表和 `/healthz`。恢复前最好在预发环境验证。

---

## 8. 安全加固

- 强制 HTTPS；HSTS 仅在确认全站 HTTPS 后启用（应用在 `NODE_ENV=production` 时会发送 HSTS）。
- 后台不要暴露在无认证的公网路径；本项目自带登录，但仍建议配合 IP 白名单/VPN。
- 修改默认 `ADMIN_PASSWORD`；使用密码管理器。
- `SESSION_SECRET`、`WEBHOOK_SECRET`、应用私钥至少 32 字节随机；定期轮换。
- 私钥文件权限 `600`，目录 `700`；不要打包进镜像层。
- 不把 `data/`、`logs/` 放在 Web 根目录。
- 校验回调方也做时间窗 + 幂等；不要只依赖签名。
- 严格限制后台访问来源；CSRF 已开启，不要关闭。
- 定期查看 `provider_notifications` 中 `verified=0` 的记录。
- 不要运行演示回调接收器作为生产回调服务；它只用于本地演示。

---

## 9. 时区

支付宝 `timestamp` 使用 GMT+8。`src/server.js` 会在加载支付宝 SDK 前设置：

```js
process.env.TZ = process.env.TZ || 'Asia/Shanghai';
```

容器/systemd 仍建议显式设置 `TZ=Asia/Shanghai`。数据库存 UTC ISO 时间，页面按 Asia/Shanghai 展示。

---

## 10. 扩展与多实例

当前实现是**单实例**设计：

- 后台会话在进程内存；
- 限流在进程内存；
- 轮询器和回调投递器在应用进程内；
- SQLite 单写者。

要水平扩展，需要：

1. 会话 → Redis；
2. 限流 → Redis/网关；
3. 订单数据库 → PostgreSQL/MySQL（需重写 repository 层）；
4. 轮询/回调 worker 独立部署，并使用分布式锁/任务队列（如同一条订单只由一个 worker 处理）；
5. 回调 outbox 使用 `SELECT ... FOR UPDATE SKIP LOCKED` 或队列服务。

在完成这些改造前，不要启动多个实例同时连同一个数据库，否则可能重复查单/重复回调（虽然业务层有幂等，但会产生额外请求和日志）。

---

## 11. 升级与回滚

```bash
cd /opt/qingyu-cashier
node scripts/backup-db.js
git fetch --all && git checkout <new-tag>
pnpm install --prod --frozen-lockfile
systemctl restart qingyu-cashier
curl -fsS http://127.0.0.1:3000/healthz
```

回滚：切回上一版本代码，恢复升级前数据库备份，重启。数据库 schema 目前只做 `CREATE TABLE IF NOT EXISTS`，新增字段需要自行写迁移。

---

## 12. 常见问题

| 现象 | 排查 |
| --- | --- |
| Nginx 502 | 应用未启动/端口不对；`systemctl status`、`journalctl -u qingyu-cashier` |
| 后台登录后立刻退出 | Cookie `Secure` 但用 HTTP 访问；或反向代理未传 `X-Forwarded-Proto` |
| CSRF 校验失败 | 页面停留过久会话过期；刷新页面重新登录 |
| 支付宝通知 403/401 | WAF/Basic Auth/防火墙拦截；检查 Nginx 与安全组 |
| 订单一直 pending | 查单循环异常/未启动；看订单查询记录与 `logs/` |
| `database is locked` | 多个进程同时写、长事务、数据库在 NFS/SMB；只保留一个实例，使用本地磁盘 |
| `node:sqlite` ExperimentalWarning | Node 24 的正常提示，不影响运行；关注 Node 版本文档 |
| 回调 `skipped` | `MERCHANT_NOTIFY_URL` 为空或不是 http(s) |
| 回调一直 401 | 接收方 `WEBHOOK_SECRET` 不一致；未使用 raw body 验签 |
