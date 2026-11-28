import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * 打开 SQLite 并幂等执行 schema.sql。
 * 生产环境建议单独备份 data/cashier.db（以及 -wal/-shm）。
 */
export function openDatabase({ filename, schemaPath }) {
  if (filename !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(filename)), { recursive: true });
  }
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (filename !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');

  if (!schemaPath) throw new Error('openDatabase 缺少 schemaPath');
  db.exec(fs.readFileSync(schemaPath, 'utf8'));
  return db;
}

/** 同步事务；回调内不要执行 await，否则会长时间占用写锁。 */
export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* ignore rollback failure */ }
    throw error;
  }
}

export function closeDatabase(db) {
  try { db.close(); } catch { /* already closed */ }
}
