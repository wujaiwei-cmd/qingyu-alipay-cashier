import express from 'express';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { SessionStore, sessionMiddleware } from './middleware/session.js';
import { securityHeaders, requestLogger } from './middleware/security.js';
import { notFoundHandler, errorHandler } from './middleware/errors.js';
import { registerViewHelpers } from './view-helpers.js';
import { publicRoutes } from './routes/public.js';
import { mockRoutes } from './routes/mock.js';
import { alipayRoutes } from './routes/alipay.js';
import { adminRoutes } from './routes/admin.js';

export function createApp({ config, logger, db, services }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.set('view engine', 'ejs');
  app.set('views', config.viewsDir);

  const sessions = new SessionStore({ ttlMs: config.session.ttlMs });
  app.locals.sessionStore = sessions;

  registerViewHelpers(app, config);

  app.use(securityHeaders({ isProduction: config.isProduction }));
  app.use(requestLogger(logger));
  app.use('/assets', express.static(path.join(config.publicDir, 'assets'), {
    maxAge: config.isProduction ? '1h' : 0,
    etag: true,
    fallthrough: true,
  }));
  app.use(express.urlencoded({ extended: false, limit: '128kb' }));
  app.use(express.json({ limit: '64kb' }));
  app.use(sessionMiddleware({ store: sessions, config }));

  app.use((req, res, next) => {
    res.locals.currentPath = req.path;
    res.locals.admin = req.session?.admin ?? null;
    res.locals.flash = null;
    if (req.session?.flash) {
      res.locals.flash = req.session.flash;
      req.session.flash = null;
    }
    res.locals.csrfToken = req.session?.csrf ?? '';
    res.locals.envName = config.nodeEnv;
    res.setHeader('X-Request-Id', req.get('x-request-id') || randomUUID());
    next();
  });

  app.get('/healthz', (req, res) => {
    try {
      db.prepare('SELECT 1 AS ok').get();
      res.json({ ok: true, mode: config.paymentMode, time: new Date().toISOString() });
    } catch (error) {
      logger.error('健康检查失败', { error });
      res.status(503).json({ ok: false });
    }
  });

  app.use('/', publicRoutes({ config, services, logger, sessions }));
  app.use('/', mockRoutes({ config, services, logger }));
  app.use('/', alipayRoutes({ config, services, logger }));
  app.use('/admin', adminRoutes({ config, services, logger, sessions }));

  app.use(notFoundHandler);
  app.use(errorHandler(logger));

  app.locals.closeSessions = () => sessions.close();
  return app;
}
