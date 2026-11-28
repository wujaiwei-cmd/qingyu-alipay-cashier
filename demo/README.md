# 本地演示说明

本目录的 `callback-receiver.js` 是一个**仅用于演示**的商户回调接收服务：

- 监听 `127.0.0.1:3100`；
- `POST /callback` 接收收银台回调；
- 用 `WEBHOOK_SECRET` 校验 `X-Webhook-Signature`；
- 把事件追加到 `demo/received.jsonl`；
- 首页每 4 秒自动刷新，展示订单号、事件、验签结果和原始 JSON。

## 启动

```powershell
# 项目根目录
pnpm run demo:receiver
```

浏览器打开 <http://127.0.0.1:3100/>。

## 与主应用的关系

主应用 `.env` 中：

```ini
MERCHANT_NOTIFY_URL=http://127.0.0.1:3100/callback
WEBHOOK_SECRET=与接收器相同的值
```

接收器从项目根目录 `.env` 读取 `WEBHOOK_SECRET`，因此两边自动一致。若你把主应用部署到别处，请让接收器也使用相同密钥。

## 注意

- 该服务没有鉴权、只监听回环地址，不要暴露到公网，也不要作为生产回调服务。
- `received.jsonl` 已在 `.gitignore` 中忽略。
- 删除 `received.jsonl` 并重启接收器可清空演示记录。
