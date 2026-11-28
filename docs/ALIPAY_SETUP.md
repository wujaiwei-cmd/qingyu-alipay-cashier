# 支付宝开放平台配置指南

本文说明如何从零获取本项目需要的支付宝参数，并切换到真实/沙箱收款。

> 支付宝开放平台的产品入口、签约要求和页面可能调整。以下步骤以当前常见流程为准，具体以开放平台控制台为准。遇到入口变化时，先在控制台搜索产品名或接口名。

---

## 0. 先确认：不能使用“转账到银行卡”收款

支付宝开放平台的“转账到银行卡”是**出款**产品，对应 `alipay.fund.trans.uni.transfer` 等接口：商户把钱打给用户银行卡。它没有“生成一笔待客户付款的银行卡转账订单并自动查询到账”的收款能力。

因此：

- 不能把 `alipay.fund.trans.uni.transfer` 当作收款接口；
- 不能通过轮询个人支付宝账单来确认客户付款；
- 不能把客户上传的转账截图当作支付成功；
- 本项目只对接官方收银台产品：电脑网站支付 / 手机网站支付。

如果你的业务确实需要“银行转账收款”，只能走持牌机构/银行的商户收单产品，或采用人工对账（不自动确认支付）。本项目不提供后者，也不提供个人转账代收。

---

## 1. 准备账号与应用

1. 打开 [支付宝开放平台](https://open.alipay.com/)，用已实名认证的账号登录。
2. 进入“控制台 → 应用管理 → 创建应用”。选择网页/移动应用类型，填写名称、简介、图标。
3. 在应用详情页获取 **APPID**（形如 `2021000000000000`）。
4. 在“产品绑定”/“能力列表”中搜索并添加：
   - **电脑网站支付**：对应 `alipay.trade.page.pay`；
   - 或 **手机网站支付**：对应 `alipay.trade.wap.pay`。
5. 按平台提示完成签约。不同主体、行业和产品要求的材料不同（可能需要营业执照、网站备案、经营场景说明等），以控制台要求为准。
6. 在“开发设置 → 接口加签方式”选择 **公钥模式**、**RSA2**。本项目不支持证书模式；如你使用证书模式，需要自行改造 `src/alipay/alipay-provider.js`。

> 仅有 APPID 不够。没有签约对应收银产品，调用页面支付会返回无权限/产品未开通。

---

## 2. 生成并配置 RSA2 密钥

### 2.1 生成应用密钥对

在项目根目录运行：

```bash
node scripts/generate-keys.js
```

会生成：

```text
secrets/app-private.pem   # 应用私钥，只留在服务器
secrets/app-public.pem    # 应用公钥，上传到开放平台
```

也可以使用支付宝开放平台的“密钥生成工具”。要求：

- 算法：RSA2（SHA256withRSA）
- 密钥长度：2048 位
- 私钥格式：PKCS#8（推荐，本项目自动识别）；也兼容支付宝工具导出的 PKCS#1（`BEGIN RSA PRIVATE KEY`）
- 不要把私钥提交到 Git、聊天工具或工单。

### 2.2 上传应用公钥

在开放平台应用详情 →“开发设置 → 接口加签方式”：

1. 选择“公钥模式”；
2. 将 `secrets/app-public.pem` 的完整内容粘贴到“应用公钥”；
3. 保存后，平台会生成/展示 **支付宝公钥**。

### 2.3 下载支付宝公钥（最容易配错的一步）

把平台展示的 **支付宝公钥** 保存为：

```text
secrets/alipay-public.pem
```

注意：

- 不是 `app-public.pem`；
- 不是“应用公钥”；
- 不是支付宝根证书；
- 公钥内容包含 `-----BEGIN PUBLIC KEY-----` 和 `-----END PUBLIC KEY-----`。

本项目用这把公钥验证：

- `alipay.trade.query` 的响应签名；
- 支付宝异步通知的 `sign`。

配错会导致“查单响应验签失败”或“异步通知全部被拒绝”。

### 2.4 配置 `.env`

```ini
PAYMENT_MODE=alipay
ALIPAY_APP_ID=2021000000000000
ALIPAY_PRIVATE_KEY_PATH=secrets/app-private.pem
ALIPAY_PUBLIC_KEY_PATH=secrets/alipay-public.pem
ALIPAY_GATEWAY=https://openapi.alipay.com/gateway.do
ALIPAY_PRODUCT=page
ALIPAY_SELLER_ID=2088000000000000
ALIPAY_SANDBOX=false
```

`ALIPAY_SELLER_ID` 是收款支付宝账号的 PID（2088 开头）。建议填写：异步通知会额外校验 `seller_id`，降低配置错账号的风险。若不确定，可先留空，上线前补上。

---

## 3. 配置公网回调地址

支付宝需要能访问你的服务器，才能发送异步通知。

```ini
APP_BASE_URL=https://pay.example.com
```

系统会据此生成：

```text
异步通知：https://pay.example.com/api/alipay/notify
同步返回：https://pay.example.com/payment/return
```

要求：

- 必须是支付宝可访问的 HTTP/HTTPS 地址；生产环境必须 HTTPS。
- 域名/端口不能被防火墙、WAF、Basic Auth 拦截。
- 不要使用 `localhost`、`127.0.0.1` 或内网地址。
- 反向代理必须传递 `Host`、`X-Forwarded-For`、`X-Forwarded-Proto`；应用侧设置 `TRUST_PROXY=true`。
- 如果使用 CDN/WAF，确认 `POST /api/alipay/notify` 不被挑战页或人机验证拦截。

支付宝异步通知要求商户返回纯文本 `success`（本系统已实现）；返回其他内容会被视为失败并重试。

---

## 4. 沙箱联调

沙箱适合验证签名、页面跳转、查单和通知，不产生真实资金。

1. 在开放平台进入“沙箱”/“开发者工具 → 沙箱环境”，创建或查看沙箱应用。
2. 获取沙箱 **APPID**、沙箱应用私钥/公钥、沙箱支付宝公钥。
3. 使用沙箱买家账号完成支付（沙箱控制台通常提供买家账号和登录密码）。
4. 配置：

```ini
PAYMENT_MODE=alipay
ALIPAY_SANDBOX=true
ALIPAY_GATEWAY=https://openapi-sandbox.dl.alipaydev.com/gateway.do
ALIPAY_APP_ID=沙箱 APPID
ALIPAY_PRIVATE_KEY_PATH=secrets/sandbox-app-private.pem
ALIPAY_PUBLIC_KEY_PATH=secrets/sandbox-alipay-public.pem
ALIPAY_PRODUCT=page
APP_BASE_URL=https://你的公网测试域名
```

5. 沙箱网关地址如有变化，以沙箱控制台显示为准；也可以直接用 `ALIPAY_GATEWAY` 覆盖。
6. 沙箱的“支付宝公钥”与生产不通用，密钥不要混用。
7. 用 `0.01` 元测试，检查后台“运行日志 → 查单日志 / 支付宝通知”。

> 本项目没有内置真实商户密钥，仓库中的自动化测试用临时 RSA 密钥验证协议逻辑；真实沙箱支付需要你自己的沙箱应用。

---

## 5. 上线前检查清单

- [ ] `PAYMENT_MODE=alipay`，`ALIPAY_SANDBOX=false`
- [ ] APPID、应用私钥、支付宝公钥来自同一个应用/环境
- [ ] 应用已签约电脑网站支付或手机网站支付
- [ ] `APP_BASE_URL` 为 HTTPS 公网域名
- [ ] `ALIPAY_SELLER_ID` 与实际收款账号一致（建议填写）
- [ ] `MERCHANT_NOTIFY_URL` 是 HTTPS 公网地址，返回 2xx
- [ ] 修改了 `ADMIN_PASSWORD`、`SESSION_SECRET`、`WEBHOOK_SECRET`
- [ ] `SESSION_COOKIE_SECURE=true`、`TRUST_PROXY=true`
- [ ] 用 0.01 元完成一笔真实/沙箱支付
- [ ] 后台看到 `payment_queries` 成功、`provider_notifications` 验签通过
- [ ] 回调接收方返回 2xx，`outbound_notifications` 为 `success`
- [ ] 测试重复通知不会重复发货（按 `event_id` 幂等）
- [ ] 测试失败/超时订单收到 `payment.failed`
- [ ] 备份 `data/cashier.db` 与 `secrets/`（加密保管）

---

## 6. 常见错误

| 现象 | 可能原因 | 排查 |
| --- | --- | --- |
| 跳转支付宝后提示 `invalid-signature` | 应用私钥与应用公钥不匹配；密钥格式不对；用了证书模式但未配置 | 重新生成/上传同一对密钥；确认 PKCS#8、RSA2；确认 `ALIPAY_PRIVATE_KEY_PATH` 是应用私钥 |
| `isv.invalid-app-id` / 应用不存在 | APPID 与网关环境不匹配（沙箱/生产混用） | 沙箱 APPID 配沙箱网关，生产 APPID 配生产网关 |
| `isv.insufficient-isv-permissions` / 无权限 | 未签约对应收银产品 | 在开放平台添加并签约电脑/手机网站支付 |
| 查单返回 `ACQ.TRADE_NOT_EXIST` | 用户尚未在支付宝侧创建交易，或过早查单 | 属正常待支付；系统会继续轮询 |
| 查单响应验签失败 | `alipay-public.pem` 配成了应用公钥/旧公钥 | 重新下载“支付宝公钥”，确认环境一致 |
| 异步通知全部被拒绝 | 公钥错误、`app_id`/`seller_id` 不匹配、金额格式不一致 | 看后台“支付宝通知”的 `reason`；核对配置 |
| 收不到异步通知 | 公网不可达、HTTPS 证书无效、WAF 拦截、返回内容不是 `success` | 从公网 `curl -X POST` 测试；查 Nginx/WAF 日志；确认路由未被 Basic Auth 拦截 |
| 回调一直失败 | 接收方返回非 2xx、超时、签名校验失败 | 看后台回调详情的 HTTP 状态与响应；核对 `WEBHOOK_SECRET` 和签名串 |
| 订单一直 pending | 查单任务未运行、渠道查询异常、订单已过期 | 看后台订单详情的查单记录和 `last_error`；检查进程与日志 |
| 时间戳相关签名错误 | 服务器时区不是 GMT+8 | 启动脚本默认设置 `TZ=Asia/Shanghai`；容器中也可显式设置 |

---

## 7. 关键接口与签名说明

本项目使用：

| 用途 | 接口 |
| --- | --- |
| 电脑网站支付 | `alipay.trade.page.pay` |
| 手机网站支付 | `alipay.trade.wap.pay` |
| 主动查单 | `alipay.trade.query` |
| 异步通知 | 支付宝 POST 到 `notify_url`，验签后处理 `trade_status` |

请求公共参数包括 `app_id`、`method`、`format`、`charset`、`sign_type=RSA2`、`timestamp`、`version=1.0`、`biz_content` 等。SDK 会：

1. 按参数名 ASCII 排序（`sign` 除外）；
2. 拼接 `key=value&...`；
3. 用应用私钥做 SHA256withRSA，Base64 编码；
4. 生成跳转 URL 或 POST 表单。

异步通知验签使用支付宝公钥；本项目还校验 `app_id`、`seller_id`、`out_trade_no`、`total_amount`。任何一项不通过都不会改订单状态，并会记录到 `provider_notifications`。

---

## 8. 官方资料

- [支付宝开放平台](https://open.alipay.com/)
- [电脑网站支付接口文档](https://opendocs.alipay.com/open-v3/2423fad5_alipay.trade.page.pay)
- [自行实现签名（RSA2 规则）](https://opendocs.alipay.com/common/057k53)
- [Alipay Node.js 官方 SDK](https://github.com/alipay/alipay-sdk-nodejs-all)

平台文档入口和产品签约要求会更新，请以控制台当前展示为准。
