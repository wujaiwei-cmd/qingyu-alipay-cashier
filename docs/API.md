# 商户结果通知（Webhook）API

当订单支付成功、失败或超时，系统会向 `.env` 中的 `MERCHANT_NOTIFY_URL` 发送 HTTP POST。回调采用 **outbox + 自动重试**，所有投递尝试都可在后台“回调记录”中查看。

---

## 1. 请求

```http
POST /your-callback-path HTTP/1.1
Host: api.example.com
Content-Type: application/json; charset=utf-8
User-Agent: QingyuPay-Webhook/1.0
X-Webhook-Id: evt_98766eac58794482a8521a7a5dc03aff
X-Webhook-Event: payment.succeeded
X-Webhook-Timestamp: 1795836665
X-Webhook-Signature: sha256=bb7d...（64 位十六进制）
```

请求体为 UTF-8 JSON，**签名为原始请求体字节**。接收方必须保留 raw body，不能先反序列化再重新 `JSON.stringify`，否则空格、字段顺序等变化会导致签名不一致。

---

## 2. 签名校验

```text
signature = HMAC-SHA256(
  key = WEBHOOK_SECRET,
  message = timestamp + "." + rawBody
).hex()
```

请求头中的格式为 `sha256=<hex>`。

校验步骤：

1. 读取 `X-Webhook-Timestamp`、`X-Webhook-Signature`；
2. 校验时间戳与当前时间差不超过 5 分钟（防重放）；
3. 用原始 body 计算 HMAC，做**常量时间比较**；
4. 校验 `event.id` 是否已处理（幂等）；
5. 用 `order_no` 在本地数据库核对金额与订单状态，不要只信回调内容；
6. 处理成功返回任意 **2xx**（建议 `200 {"ok":true}`）。

### Node.js 示例（Express raw body）

```js
import express from 'express';
import crypto from 'node:crypto';

const app = express();
const SECRET = process.env.WEBHOOK_SECRET;
const seen = new Set(); // 生产环境应使用数据库唯一索引

app.post('/payments/alipay/callback',
  express.raw({ type: 'application/json', limit: '256kb' }),
  (req, res) => {
    const raw = req.body.toString('utf8');
    const timestamp = String(req.get('x-webhook-timestamp') || '');
    const signature = String(req.get('x-webhook-signature') || '');
    const expected = crypto.createHmac('sha256', SECRET)
      .update(`${timestamp}.${raw}`)
      .digest('hex');

    const a = Buffer.from(expected);
    const b = Buffer.from(signature.replace(/^sha256=/, ''));
    const valid = a.length === b.length && crypto.timingSafeEqual(a, b);
    const age = Math.abs(Date.now() / 1000 - Number(timestamp));
    if (!valid || !Number.isFinite(age) || age > 300) {
      return res.status(401).json({ ok: false });
    }

    const event = JSON.parse(raw);
    if (seen.has(event.id)) return res.json({ ok: true, duplicate: true });
    seen.add(event.id);

    // TODO: 在自己的数据库事务里按 order_no 核对金额，再发货/开通。
    console.log(event.event, event.data.order_no, event.data.amount);
    return res.json({ ok: true });
  });
```

### PHP 示例

```php
<?php
$secret = getenv('WEBHOOK_SECRET');
$raw = file_get_contents('php://input');
$timestamp = $_SERVER['HTTP_X_WEBHOOK_TIMESTAMP'] ?? '';
$signature = $_SERVER['HTTP_X_WEBHOOK_SIGNATURE'] ?? '';
$expected = 'sha256=' . hash_hmac('sha256', $timestamp . '.' . $raw, $secret);

if (!hash_equals($expected, $signature)) {
    http_response_code(401);
    echo json_encode(['ok' => false]);
    exit;
}
if (abs(time() - (int)$timestamp) > 300) {
    http_response_code(401);
    echo json_encode(['ok' => false]);
    exit;
}

$event = json_decode($raw, true);
// TODO: 按 $event['id'] 幂等；按 $event['data']['order_no'] 核对本地订单金额。
http_response_code(200);
echo json_encode(['ok' => true]);
```

---

## 3. 事件类型

| `event` | 触发条件 | 订单状态 |
| --- | --- | --- |
| `payment.succeeded` | 查单或验签通过的异步通知确认 `TRADE_SUCCESS` / `TRADE_FINISHED` | `paid` |
| `payment.failed` | 支付宝返回 `TRADE_CLOSED`，或订单到期且最终查单未支付 | `failed` / `expired` |

同一订单最多各有一条 `payment.succeeded` 和 `payment.failed` 记录。如果订单先超时收到 `payment.failed`，之后又收到迟到的成功通知，系统会再发送 `payment.succeeded`。接收方应以“成功优先、按订单号核对”为原则处理，不能因为先收到失败就永久拒绝后续成功。

---

## 4. 成功回调载荷

```json
{
  "id": "evt_98766eac58794482a8521a7a5dc03aff",
  "event": "payment.succeeded",
  "created_at": "2026-11-28T03:31:05.768Z",
  "data": {
    "order_no": "QY20261128113104X468VA",
    "subject": "青屿会员 · 月度",
    "amount": "9.90",
    "amount_cents": 990,
    "currency": "CNY",
    "status": "paid",
    "provider": "alipay",
    "provider_trade_no": "2026112822001234567890",
    "paid_at": "2026-11-28T03:31:04.000Z",
    "failure_reason": null
  }
}
```

字段说明：

| 字段 | 说明 |
| --- | --- |
| `id` | 事件唯一 ID，幂等键；手动重发保持不变 |
| `event` | `payment.succeeded` / `payment.failed` |
| `created_at` | 事件生成时间（UTC ISO） |
| `data.order_no` | 商户订单号 |
| `data.amount` | 金额字符串，两位小数 |
| `data.amount_cents` | 金额分值，避免浮点误差 |
| `data.status` | 订单最终状态 |
| `data.provider` | `alipay`；演示模式为 `alipay-mock` |
| `data.provider_trade_no` | 支付宝交易号 |
| `data.paid_at` | 支付时间，未支付为 `null` |
| `data.failure_reason` | 失败/超时原因，成功为 `null` |

## 5. 失败回调载荷

```json
{
  "id": "evt_6eac58794482a8521a7a5dc03aff98",
  "event": "payment.failed",
  "created_at": "2026-11-28T04:01:05.000Z",
  "data": {
    "order_no": "QY20261128113104X468VA",
    "subject": "青屿会员 · 月度",
    "amount": "9.90",
    "amount_cents": 990,
    "currency": "CNY",
    "status": "expired",
    "provider": "alipay",
    "provider_trade_no": null,
    "paid_at": null,
    "failure_reason": "订单超时未支付"
  }
}
```

---

## 6. 重试与超时

| 项目 | 规则 |
| --- | --- |
| 成功判定 | HTTP 2xx |
| 超时 | 默认 10 秒（`WEBHOOK_TIMEOUT_MS`） |
| 重试间隔 | 5s、15s、60s、5min、15min |
| 最大尝试 | 默认 6 次（`WEBHOOK_MAX_ATTEMPTS`） |
| 失败后 | 状态 `failed`，后台可手动重发 |
| 响应记录 | 保留前 4000 字符，写入 `notification_attempts` |
| 重定向 | 不跟随；3xx 视为失败 |

重试采用至少一次投递，接收方必须按 `X-Webhook-Id` / `event.id` 做幂等。

---

## 7. 手工重发

后台支持两种方式：

- 订单详情 →“重发回调”：重发该订单最新一条回调；
- 回调详情 →“重新投递”：重发指定回调。

重发会复用同一个 `event.id`，但重新生成时间戳和签名；累计 `attempt_count` 保留并继续递增，便于逐次追溯。接收方仍应按事件 ID 幂等。

---

## 8. 排查

后台“回调记录”提供：

- 目标 URL；
- 当前状态（待投递 / 投递中 / 已送达 / 失败 / 未配置）；
- 尝试次数、最近 HTTP 状态；
- 下一次重试时间；
- 每次尝试的响应片段与错误；
- 完整 JSON 载荷。

如果 `MERCHANT_NOTIFY_URL` 为空或不是 `http(s)`，回调会被标记为 `skipped`，不发起请求。生产环境应配置公网 HTTPS 地址。

---

## 9. 订单状态查询（只读，面向前台页面）

系统还提供带订单令牌的只读接口：

```http
GET /api/orders/{order_no}/status?token={token}
```

返回订单状态、金额、查单次数、最新回调状态；`token` 是下单时生成的 HMAC 访问令牌，前台状态页用它轮询。该接口不提供修改能力，不能替代后台或支付渠道通知。
