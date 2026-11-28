import path from 'node:path';
import dotenv from 'dotenv';
import { ROOT_DIR, resolveFromRoot } from '../src/config.js';
import { openDatabase } from '../src/db.js';

dotenv.config({ path: path.join(ROOT_DIR, '.env') });

const dbPath = process.env.DB_PATH || 'data/cashier.db';
const filename = dbPath === ':memory:' ? ':memory:' : resolveFromRoot(dbPath);
const db = openDatabase({ filename, schemaPath: path.join(ROOT_DIR, 'sql', 'schema.sql') });

const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
const counts = Object.fromEntries(tables.map(({ name }) => [name, db.prepare(`SELECT COUNT(*) AS c FROM "${name}"`).get().c]));
console.log(`数据库已初始化：${filename}`);
console.log(`表：${tables.map((t) => t.name).join(', ')}`);
console.log(`记录数：${JSON.stringify(counts)}`);
db.close();
