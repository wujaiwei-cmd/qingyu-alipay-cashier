import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { ROOT_DIR, resolveFromRoot } from '../src/config.js';
import { DatabaseSync } from 'node:sqlite';

dotenv.config({ path: path.join(ROOT_DIR, '.env') });

const source = resolveFromRoot(process.env.DB_PATH || 'data/cashier.db');
if (!fs.existsSync(source)) {
  console.error(`数据库不存在：${source}`);
  process.exit(1);
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const dir = path.join(ROOT_DIR, 'data', 'backups');
fs.mkdirSync(dir, { recursive: true });
const target = path.join(dir, `cashier-${stamp}.db`);

const db = new DatabaseSync(source);
try {
  db.prepare('VACUUM INTO ?').run(target);
  console.log(`备份完成：${target}`);
  console.log(`大小：${(fs.statSync(target).size / 1024).toFixed(1)} KB`);
} finally {
  db.close();
}
