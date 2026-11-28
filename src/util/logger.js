import fs from 'node:fs';
import path from 'node:path';
import { formatDate } from './time.js';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

function serializeMeta(meta) {
  const out = {};
  for (const [key, value] of Object.entries(meta || {})) {
    if (value instanceof Error) {
      out[key] = { message: value.message, name: value.name, stack: value.stack };
    } else if (typeof value === 'bigint') {
      out[key] = value.toString();
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * 轻量结构化日志：控制台 + 按天 JSONL 文件。
 * 不依赖第三方库，方便在单机/容器里直接排障。
 */
export function createLogger({ dir, level = 'info', console: toConsole = true, name = 'app' } = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;
  if (dir) fs.mkdirSync(dir, { recursive: true });

  function write(levelName, message, meta = {}) {
    if ((LEVELS[levelName] ?? 99) < threshold) return;
    const ts = new Date().toISOString();
    const entry = { ts, level: levelName, logger: name, msg: String(message), ...serializeMeta(meta) };
    const line = `${JSON.stringify(entry)}\n`;
    if (dir) {
      try {
        const file = path.join(dir, `app-${formatDate(new Date())}.log`);
        fs.appendFileSync(file, line, 'utf8');
      } catch (error) {
        if (toConsole) console.error('logger write failed:', error.message);
      }
    }
    if (toConsole) {
      const fn = levelName === 'error' ? console.error : levelName === 'warn' ? console.warn : console.log;
      fn(line.trimEnd());
    }
  }

  return {
    debug: (msg, meta) => write('debug', msg, meta),
    info: (msg, meta) => write('info', msg, meta),
    warn: (msg, meta) => write('warn', msg, meta),
    error: (msg, meta) => write('error', msg, meta),
  };
}

export const silentLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};
