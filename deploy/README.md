# 部署样例

- `qingyu-cashier.service`：systemd 单元样例，路径为 `/opt/qingyu-cashier`，按实际修改。
- `nginx.conf.example`：HTTPS 反向代理样例，必须替换域名和证书路径。

完整步骤、Windows/NSSM、备份、监控和扩容注意事项见 [../docs/DEPLOYMENT.md](../docs/DEPLOYMENT.md)。

注意：演示回调接收器 `demo/callback-receiver.js` 只用于本地验证，不要作为生产回调服务暴露到公网。
