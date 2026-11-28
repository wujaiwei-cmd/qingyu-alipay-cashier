import path from 'node:path';
import dotenv from 'dotenv';
import { ROOT_DIR, loadConfig } from './config.js';
import { createLogger } from './util/logger.js';
import { createSystem } from './bootstrap.js';
import { startWorkers } from './workers.js';

dotenv.config({ path: path.join(ROOT_DIR, '.env') });

const config = loadConfig();
const logger = createLogger({ dir: config.logDir, level: process.env.LOG_LEVEL || 'info' });

for (const warning of config.warnings) logger.warn(warning);

const system = createSystem({ config, logger });
const workers = startWorkers({
  config,
  logger,
  orders: system.orders,
  notifications: system.notifications,
});

const server = system.app.listen(config.port, () => {
  logger.info('收银台已启动', {
    url: config.baseUrl,
    port: config.port,
    mode: config.paymentMode,
    product: config.paymentMode === 'alipay' ? config.alipay.product : 'mock',
    db: config.dbPath,
  });
  if (config.paymentMode === 'mock') {
    logger.warn('当前为本地模拟支付模式，不会发生真实扣款；真实收款请配置 PAYMENT_MODE=alipay。');
  }
});

server.on('error', (error) => {
  logger.error('HTTP 服务启动失败', { error, port: config.port });
  process.exitCode = 1;
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('正在关闭服务', { signal });
  workers.stop();
  server.close(() => {
    try { system.close(); } catch (error) { logger.error('关闭数据库失败', { error }); }
    logger.info('服务已关闭');
    process.exit(0);
  });
  setTimeout(() => {
    logger.error('优雅关闭超时，强制退出');
    process.exit(1);
  }, 10000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  logger.error('未处理的 Promise 拒绝', { error: reason instanceof Error ? reason : new Error(String(reason)) });
});
process.on('uncaughtException', (error) => {
  logger.error('未捕获异常，进程退出', { error });
  shutdown('uncaughtException');
});
