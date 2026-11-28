import path from 'node:path';
import { openDatabase } from './db.js';
import { resolveFromRoot } from './config.js';
import { createPaymentProvider } from './alipay/index.js';
import { NotificationService } from './services/notification-service.js';
import { OrderService } from './services/order-service.js';
import { createApp } from './app.js';

/**
 * 组装数据库、支付渠道、订单服务和 Express 应用。
 * 测试可传入 :memory: 数据库与注入的 fetchImpl，不启动真实 worker。
 */
export function createSystem({ config, logger, db = null, fetchImpl = fetch }) {
  const filename = config.dbPath === ':memory:' ? ':memory:' : resolveFromRoot(config.dbPath);
  const database = db ?? openDatabase({ filename, schemaPath: config.schemaPath });

  const provider = createPaymentProvider({ config, db: database, logger });
  const notifications = new NotificationService({ db: database, config, logger, fetchImpl });
  const orders = new OrderService({ db: database, provider, notifications, config, logger });
  const app = createApp({
    config,
    logger,
    db: database,
    services: { orders, notifications, provider },
  });

  return {
    app,
    db: database,
    provider,
    notifications,
    orders,
    close() {
      try { app.locals.closeSessions?.(); } catch { /* ignore */ }
      // 只有自己打开的数据库才负责关闭；测试传入的由测试关闭。
      if (!db) {
        try { database.close(); } catch { /* already closed */ }
      }
    },
  };
}
