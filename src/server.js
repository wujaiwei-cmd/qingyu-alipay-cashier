// 先固定时区再加载支付宝 SDK：支付宝 timestamp 使用 GMT+8。
process.env.TZ = process.env.TZ || 'Asia/Shanghai';
await import('./start.js');
