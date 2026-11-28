# 青屿收银台 · 支付宝官方收银 / 查单 / 回调系统

一套可直接运行、可部署的支付宝收银解决方案：用户在商户页面点击“去付款”，跳转到**支付宝官方电脑网站支付 / 手机网站支付**收银台；服务端定时调用 `alipay.trade.query` 查单，同时接收并验签支付宝异步通知；确认结果后更新订单，并向指定商户服务发送签名回调。

> **先说明合规边界**
>
> 支付宝开放平台没有“向客户发起转账到银行卡收款”的产品。`转账到银行卡` 是商户**出款**能力（`alipay.fund.trans.uni.transfer`），不能用于收款；通过个人转账、银行卡转账截图或自动轮询个人账单来确认收款，也不属于开放平台能力，并违反平台规则。因此本项目**没有实现**该渠道，也不会提供个人转账代收/跑分能力。
>
> 本项目使用支付宝官方收银产品。真实收款需要已完成实名认证、创建应用并签约“电脑网站支付”或“手机网站支付”的支付宝商户账号。参数获取见 [docs/ALIPAY_SETUP.md](docs/ALIPAY_SETUP.md)。

---

## 1. 已实现功能

| 需求 | 实现 |
| --- | --- |
| 生成付款订单并自动跳转 | 服务端生成唯一 `out_trade_no`，用官方 SDK 生成 RSA2 签名链接，303 跳转支付宝官方收银台；也支持手机网站支付 |
| 按设定间隔查询交易状态 | 后台轮询器按 `POLL_INTERVAL_MS` 查单，失败/待支付按 2s → 4s → 8s → 15s → 30s → 60s 退避，超时订单做最终查单 |
| 确认成功或失败后自动回调 | 状态变更与回调记录同事务落库（outbox），异步投递到 `MERCHANT_NOTIFY_URL`；非 2xx 自动重试 |
| 后台展示实时状态 | 运营概览、订单列表/详情、状态筛选、查单次数、回调状态、最近查询 |
| 手动重查 | 订单详情页“手动重查支付宝”，真实调用渠道接口，不伪造结果 |
| 通知记录 | 回调列表、单条回调详情、每次 HTTP 尝试、请求载荷、响应片段 |
| 查询 / 回调日志 | `payment_queries`、`provider_notifications`、`outbound_notifications`、`audit_logs`，后台“运行日志”可按订单追踪 |
| 部署与配置文档 | 本 README、`docs/DEPLOYMENT.md`、`docs/ALIPAY_SETUP.md`、`docs/API.md` |
| 测试 | 8 个自动化测试：完整付款→查单→回调、失败、超时、验签、金额校验、回调重试、后台认证与页面渲染 |

回调使用 **HMAC-SHA256** 签名，接收方可校验来源与完整性：

```text
X-Webhook-Signature: sha256=HMAC_SHA256(WEBHOOK_SECRET, timestamp + "." + rawBody)
X-Webhook-Timestamp: Unix 秒
X-Webhook-Id:        事件唯一 ID（幂等键）
```

详细协议见 [docs/API.md](docs/API.md)。

---

## 2. 技术选型

- **Node.js 24**（最低 22.5）+ 内置 `node:sqlite`：单机零外部依赖数据库，WAL 模式，方便小商户直接部署。
- **Express 4 + EJS**：服务端渲染，后台不依赖前端构建链。
- **支付宝官方 `alipay-sdk`**：RSA2 页面签名、查单响应验签、异步通知验签。
- **Node 内置 `crypto` / `fetch`**：回调 HMAC、HTTP 投递。
- **SQLite**：订单、查单、通知、回调尝试、审计日志。
- 纯 HTML/CSS/原生 JS 前端，无 CDN、无外部字体，内网/离线可用。

```
浏览器
  │ 1. 下单
  ▼
商户收银台 (Express) ── 2. 303 跳转官方收银台 ──► 支付宝
  │                                                │
  │ 3. 异步通知 (验签/金额/app_id)                 │
  │◄───────────────────────────────────────────────┘
  │ 4. 后台定时 alipay.trade.query
  │
  │ 5. 状态变更 + outbox 回调记录（同事务）
  ▼
商户回调服务 ◄── HMAC 签名 POST，失败自动退避重试
```

---

## 界面预览

以下截图来自本地模拟模式，不会产生真实扣款。

<p>
  <img src="docs/screenshots/01-home.png" alt="收银台首页" width="49%">
  <img src="docs/screenshots/04-order-paid.png" alt="支付成功状态页" width="49%">
</p>
<p>
  <img src="docs/screenshots/06-admin-dashboard.png" alt="商家后台概览" width="49%">
  <img src="docs/screenshots/08-admin-order-detail.png" alt="订单详情与查单日志" width="49%">
</p>
<p>
  <img src="docs/screenshots/02-mock-cashier.png" alt="本地模拟收银台" width="49%">
  <img src="docs/screenshots/11-callback-receiver.png" alt="商户回调接收器" width="49%">
</p>

更多截图见 [docs/screenshots](docs/screenshots)。

---

## 3. 快速运行（演示模式）

演示模式使用本地模拟收银台，不连接支付宝、不产生真实扣款；但**付款 → 定时查单 → 订单状态 → 商户回调**的代码路径与真实模式一致。

### 环境

- Windows / Linux / macOS
- Node.js 24（`node --version` 确认；项目使用 `node:sqlite`）
- pnpm 10

### 启动

```powershell
# 1. 安装依赖
pnpm install

# 2. 创建本地配置。当前演示工作区已有 .env，可跳过本段。
#    从源码包部署时取消下面一行的注释：
# Copy-Item .env.example .env
#    然后把 PAYMENT_MODE 改成 mock，并设置自己的
#    SESSION_SECRET / WEBHOOK_SECRET / ADMIN_PASSWORD

# 3. 初始化数据库
pnpm run init-db

# 4. 终端 A：启动商户回调接收器（演示服务，监听 3100）
pnpm run demo:receiver

# 5. 终端 B：启动收银台（监听 3000）
pnpm start
```

打开：

- 收银台：<http://127.0.0.1:3000/>
- 商家后台：<http://127.0.0.1:3000/admin>
- 回调接收器：<http://127.0.0.1:3100/>

当前本地演示实例的后台用户名和密码来自未提交的 `.env`：

- `ADMIN_USERNAME`
- `ADMIN_PASSWORD`

仓库不包含 `.env`，因此从仓库部署时请按 `DEMO_ACCOUNT.md` 设置自己的密码。上线前必须修改 `ADMIN_PASSWORD`、`SESSION_SECRET`、`WEBHOOK_SECRET`，并使用 HTTPS。

### 演示步骤

1. 在收银台填写商品名和金额（例如 `9.90`），点击“去付款”。
2. 页面跳转到明确标注“本地模拟收银台”的页面，点击“模拟支付成功”。
3. 回到订单状态页，会显示“等待支付结果”；约 2–4 秒后自动变为“支付成功”。
4. 打开 `http://127.0.0.1:3100/`，可以看到商户回调接收器收到 `payment.succeeded`，并显示“签名通过”。
5. 打开后台订单详情，可看到查单记录、商户回调、审计日志；点击“手动重查”验证幂等。
6. 再下一单并点击“模拟支付失败”，可看到 `payment.failed` 回调和失败状态。

也可以直接运行自动化测试，复现同样的链路：

```powershell
pnpm test
```

---

## 4. 切换真实支付宝收款

1. 注册/登录 [支付宝开放平台](https://open.alipay.com/)，创建网页/移动应用。
2. 添加并签约**电脑网站支付**（`alipay.trade.page.pay`）或**手机网站支付**（`alipay.trade.wap.pay`）。
3. 生成 RSA2 应用密钥对（可用项目脚本），上传应用公钥，下载**支付宝公钥**。
4. 修改 `.env`：

```ini
PAYMENT_MODE=alipay
APP_BASE_URL=https://pay.example.com
ALIPAY_APP_ID=2021xxxxxxxxxxxx
ALIPAY_PRIVATE_KEY_PATH=secrets/app-private.pem
ALIPAY_PUBLIC_KEY_PATH=secrets/alipay-public.pem
ALIPAY_GATEWAY=https://openapi.alipay.com/gateway.do
ALIPAY_PRODUCT=page
ALIPAY_SELLER_ID=2088xxxxxxxxxxxx
MERCHANT_NOTIFY_URL=https://api.example.com/payments/alipay/callback
```

5. 重启服务，用支付宝沙箱或真实账号完成小额支付；观察后台查单、异步通知与回调记录。
6. 确认 `APP_BASE_URL` 是支付宝可访问的 HTTPS 公网地址，`/api/alipay/notify` 未被防火墙/WAF 拦截。

完整参数获取、沙箱与常见错误见 [docs/ALIPAY_SETUP.md](docs/ALIPAY_SETUP.md)。

---

## 5. 主要配置

| 变量 | 说明 | 默认 |
| --- | --- | --- |
| `PAYMENT_MODE` | `mock` 本地模拟 / `alipay` 官方接口 | `mock` |
| `APP_BASE_URL` | 外部可访问的站点根地址，用于 return/notify URL | `http://127.0.0.1:3000` |
| `PORT` | HTTP 端口 | `3000` |
| `DB_PATH` | SQLite 路径，`data/cashier.db` | `data/cashier.db` |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | 后台账号 | `admin` / 见 `.env` |
| `SESSION_SECRET` | 会话/订单令牌派生密钥 | 必须替换 |
| `MERCHANT_NOTIFY_URL` | 业务回调地址 | 演示接收器 |
| `WEBHOOK_SECRET` | 回调 HMAC 密钥 | 必须替换 |
| `WEBHOOK_MAX_ATTEMPTS` | 最大投递次数 | `6` |
| `POLL_INTERVAL_MS` | 轮询扫描间隔 | `3000` |
| `POLL_INITIAL_DELAY_MS` | 下单后首次查单延迟 | `3000` |
| `ORDER_TTL_MS` | 订单支付有效期 | `1800000`（30 分钟） |
| `MAX_AMOUNT_CENTS` | 单笔最大金额（分） | `5000000`（5 万元） |
| `ALIPAY_APP_ID` | 开放平台应用 ID | — |
| `ALIPAY_PRIVATE_KEY_PATH` | 应用私钥 PEM（PKCS#8 / PKCS#1） | — |
| `ALIPAY_PUBLIC_KEY_PATH` | 支付宝公钥 PEM | — |
| `ALIPAY_PRODUCT` | `page` / `wap` | `page` |
| `ALIPAY_SELLER_ID` | 收款支付宝账号 PID，建议填写 | — |
| `ALIPAY_SANDBOX` | 使用沙箱网关 | `false` |

所有变量与生产建议见 [.env.example](.env.example) 和 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

---

## 6. 目录结构

```text
.
├─ src/
│  ├─ server.js / start.js      # 启动、优雅关闭
│  ├─ app.js                    # Express 组装、安全头、会话、错误处理
│  ├─ config.js                 # 环境变量校验
│  ├─ db.js / sql/schema.sql    # SQLite 初始化与事务
│  ├─ alipay/                   # 官方支付宝适配器 + 本地模拟器
│  ├─ services/
│  │  ├─ order-service.js       # 订单状态机、查单、幂等
│  │  └─ notification-service.js# outbox、HMAC、重试
│  ├─ routes/                   # 收银台、通知、后台
│  ├─ middleware/               # 会话、CSRF、限流、安全头
│  └─ workers.js                # 查单循环 + 回调投递循环
├─ views/                       # EJS 页面
├─ public/                      # CSS/JS/favicon
├─ sql/                         # schema + 运维查询
├─ scripts/                     # 初始化、密钥、备份
├─ demo/callback-receiver.js    # 演示回调接收器
├─ tests/                       # node:test 自动化测试
└─ docs/                        # 部署、支付宝配置、回调 API
```

---

## 7. 常用命令

```bash
pnpm start                 # 启动服务
pnpm run dev               # node --watch
pnpm run init-db           # 幂等初始化数据库
pnpm run demo:receiver     # 启动演示回调接收器
pnpm test                  # 运行全部测试
node scripts/generate-keys.js
node scripts/backup-db.js  # VACUUM INTO 在线备份
```

---

## 8. 安全设计

- **不信任浏览器**：`return_url` 只用于跳回状态页，绝不把订单置为已支付。
- **RSA2 验签**：异步通知由支付宝官方 SDK 验签；查单响应用支付宝公钥验签。
- **二次校验**：同时校验 `app_id`、`seller_id`（可选）、`out_trade_no`、`total_amount`。
- **幂等**：订单状态条件更新；回调按 `(order_no, event_type)` 唯一，重复通知不会重复回调。
- **Outbox**：状态变更和回调记录同一事务，避免支付成功但回调记录丢失。
- **CSRF / 会话**：后台登录会话 + CSRF token；登录后轮换 session；Cookie HttpOnly/SameSite。
- **限流**：下单、状态查询、后台登录、异步通知均有内存限流。
- **CSP / 安全头**：禁止 iframe 嵌入、限制脚本来源、nosniff、Referrer-Policy。
- **审计**：后台重查、登录、回调重发、通知处理等关键动作写审计日志。

已知限制：会话保存在进程内存，后台限流也是单进程；SQLite 适合中小流量单实例。需要多实例时，请将会话/限流迁移到 Redis，并为轮询器增加分布式锁或独立 worker。

---

## 9. 测试与验证状态

- `pnpm test`：8/8 通过（Node 24）。
- 已在本地演示环境完整跑通：下单 → 模拟支付 → 后台轮询 → 订单 paid → HMAC 回调 → 接收器验签成功。
- 支付宝官方链接生成、RSA2 页面签名、异步通知验签、金额/应用 ID 校验、重复通知幂等均有自动化测试。
- **未使用真实支付宝商户号或沙箱账号进行资金测试**（仓库不包含任何商户密钥）。切换真实模式后，请先按 `docs/ALIPAY_SETUP.md` 用沙箱/小额真实支付验证。

---

## 10. 合规与免责声明

本项目是技术集成示例，不构成支付业务许可、合规意见或资金托管服务。使用者应：

- 使用自己已实名认证并签约相应产品的支付宝商户应用；
- 遵守支付宝开放平台协议、商户平台规则及当地支付、税务、反洗钱等监管要求；
- 不将本系统用于个人转账代收、银行卡代收、跑分、赌博、诈骗或其他违法用途；
- 对密钥、数据库、日志和用户信息承担保管责任。

作者不对因使用本项目产生的资金损失、合规风险或第三方索赔承担责任。
