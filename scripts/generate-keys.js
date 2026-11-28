import fs from 'node:fs';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { ROOT_DIR } from '../src/config.js';

const force = process.argv.includes('--force');
const dir = path.join(ROOT_DIR, 'secrets');
fs.mkdirSync(dir, { recursive: true });

const privatePath = path.join(dir, 'app-private.pem');
const publicPath = path.join(dir, 'app-public.pem');
if (!force && (fs.existsSync(privatePath) || fs.existsSync(publicPath))) {
  console.error('secrets/app-private.pem 或 app-public.pem 已存在。如需覆盖请加 --force（旧密钥将失效）。');
  process.exit(1);
}

const { publicKey, privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

fs.writeFileSync(privatePath, privateKey, { encoding: 'utf8', mode: 0o600 });
fs.writeFileSync(publicPath, publicKey, { encoding: 'utf8', mode: 0o600 });

console.log('已生成支付宝应用密钥对（RSA 2048 / PKCS#8 / RSA2）：');
console.log(`  应用私钥：${privatePath}`);
console.log(`  应用公钥：${publicPath}`);
console.log('\n下一步：');
console.log('1. 在支付宝开放平台的应用“开发设置 -> 接口加签方式”中上传 app-public.pem 的内容。');
console.log('2. 从开放平台下载“支付宝公钥”，保存为 secrets/alipay-public.pem（注意：不是应用公钥）。');
console.log('3. 在 .env 中设置 ALIPAY_PRIVATE_KEY_PATH / ALIPAY_PUBLIC_KEY_PATH，并将私钥文件权限设为仅服务账号可读。');
console.log('4. 永远不要把 secrets/ 目录提交到 Git 或发送给他人。');
