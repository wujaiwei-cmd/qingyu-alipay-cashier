# 演示账号

本仓库**不包含 `.env`**（避免把密钥/密码提交到公开仓库）。本地演示按以下步骤：

```powershell
Copy-Item .env.example .env
# 编辑 .env：
#   PAYMENT_MODE=mock
#   SESSION_SECRET=至少32字节随机值
#   WEBHOOK_SECRET=至少32字节随机值
#   ADMIN_PASSWORD=你自己的强密码
pnpm install
pnpm run init-db
pnpm run demo:receiver   # 终端 A
pnpm start               # 终端 B
```

然后访问：

- 收银台：<http://127.0.0.1:3000/>
- 后台：<http://127.0.0.1:3000/admin>（使用你设置的 `ADMIN_USERNAME` / `ADMIN_PASSWORD`）
- 回调接收器：<http://127.0.0.1:3100/>

当前演示实例的账号由本地 `.env` 决定，未提交到仓库；不要使用示例密码上线。

生成随机值：

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```
