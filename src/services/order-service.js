import { transaction } from '../db.js';
import { newOrderNo } from '../util/ids.js';
import { formatCents } from '../util/money.js';
import { signOrderToken, verifyOrderToken } from '../util/token.js';
import { ValidationError, NotFoundError, AppError } from '../util/errors.js';
import { startOfTodayIso } from '../util/time.js';

const TERMINAL = new Set(['paid', 'failed', 'expired']);

function cleanSubject(value) {
  const subject = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (subject.length < 1 || subject.length > 64) {
    throw new ValidationError('商品名称需为 1–64 个字符');
  }
  return subject;
}

function shorten(value, max = 500) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function safeDateIso(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * 订单状态机 + 定时查单。
 *
 * 状态迁移：
 *   pending -> paid      查单/异步通知确认成功
 *   pending -> failed    支付宝明确关闭或最终查单失败
 *   pending -> expired   超过 expires_at 且最终查单仍未支付
 *   expired/failed -> paid  迟到但已验签的成功通知（以资金事实为准）
 *
 * 所有支付结果只认两种来源：服务端主动查单、验签通过的支付宝异步通知。
 * 浏览器 return_url 参数永远不能把订单改成已支付。
 */
export class OrderService {
  constructor({ db, provider, notifications, config, logger, clock = () => new Date() }) {
    this.db = db;
    this.provider = provider;
    this.notifications = notifications;
    this.config = config;
    this.logger = logger;
    this.clock = clock;
    this.inFlight = new Set();
  }

  accessToken(orderNo) {
    return signOrderToken(orderNo, this.config.security.orderTokenSecret);
  }

  verifyAccess(orderNo, token) {
    return verifyOrderToken(orderNo, token, this.config.security.orderTokenSecret);
  }

  getByNo(orderNo) {
    return this.db.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo);
  }

  mustGet(orderNo) {
    const order = this.getByNo(orderNo);
    if (!order) throw new NotFoundError('订单不存在');
    return order;
  }

  async createOrder({ subject, amountCents, ip = null }) {
    const cleanedSubject = cleanSubject(subject);
    if (!Number.isSafeInteger(amountCents) || amountCents < this.config.limits.minAmountCents || amountCents > this.config.limits.maxAmountCents) {
      throw new ValidationError('订单金额不在允许范围内');
    }

    const now = this.clock();
    let orderNo = newOrderNo(now);
    for (let i = 0; i < 5 && this.getByNo(orderNo); i += 1) {
      orderNo = newOrderNo(now);
    }
    if (this.getByNo(orderNo)) throw new AppError('生成订单号失败，请重试', { status: 503, expose: true });

    const expiresAt = new Date(now.getTime() + this.config.polling.orderTtlMs).toISOString();
    const nextQueryAt = new Date(now.getTime() + this.config.polling.initialDelayMs).toISOString();

    this.db.prepare(`
      INSERT INTO orders
        (order_no, subject, amount_cents, currency, status, provider,
         expires_at, query_attempts, next_query_at, created_at, updated_at)
      VALUES (?, ?, ?, 'CNY', 'pending', ?, ?, 0, ?, ?, ?)
    `).run(
      orderNo,
      cleanedSubject,
      amountCents,
      this.provider.name,
      expiresAt,
      nextQueryAt,
      now.toISOString(),
      now.toISOString(),
    );
    this.audit({ actor: 'customer', action: 'order.created', orderNo, ip, detail: { amountCents } });

    let order = this.mustGet(orderNo);
    try {
      const { redirectUrl } = await this.provider.createCheckout(order, {
        baseUrl: this.config.baseUrl,
        accessToken: this.accessToken(orderNo),
      });
      this.audit({
        actor: 'customer',
        action: 'order.checkout_created',
        orderNo,
        ip,
        detail: { provider: this.provider.name },
      });
      return { order: this.mustGet(orderNo), redirectUrl };
    } catch (error) {
      const message = shorten(error.message || '生成支付链接失败');
      this.db.prepare(`
        UPDATE orders
        SET status = 'failed', closed_at = ?, last_error = ?, updated_at = ?
        WHERE order_no = ? AND status = 'pending'
      `).run(now.toISOString(), message, now.toISOString(), orderNo);
      this.audit({
        actor: 'system',
        action: 'order.checkout_failed',
        orderNo,
        ip,
        detail: { message },
      });
      this.logger.error('生成支付链接失败', { orderNo, error });
      throw new AppError('暂时无法创建支付，请稍后重试', { status: 502, code: 'CHECKOUT_FAILED', expose: true });
    }
  }

  getPublicOrder(orderNo, token) {
    if (!this.verifyAccess(orderNo, token)) throw new NotFoundError('订单链接无效');
    const order = this.getByNo(orderNo);
    if (!order) throw new NotFoundError('订单不存在');
    return order;
  }

  async requery(orderNo, { source = 'manual', actor = 'system', ip = null } = {}) {
    const snapshot = this.mustGet(orderNo);
    const expired = new Date(snapshot.expires_at).getTime() <= this.clock().getTime();
    return this.queryOrder(orderNo, { source, actor, ip, allowFinal: expired || source === 'manual' });
  }

  requestImmediateQuery(orderNo) {
    const now = this.clock().toISOString();
    this.db.prepare(`
      UPDATE orders SET next_query_at = ?, updated_at = ?
      WHERE order_no = ? AND status = 'pending'
    `).run(now, now, orderNo);
  }

  /**
   * 调用支付渠道查单并推进状态。返回结构化结果而不向后台页面抛异常，
   * 便于把“支付宝暂时不可用”展示为可重试的查询失败。
   */
  async queryOrder(orderNo, { source = 'scheduler', actor = 'system', ip = null, allowFinal = false } = {}) {
    const order = this.mustGet(orderNo);
    if (order.status === 'paid') {
      return { ok: true, outcome: 'already_paid', order };
    }
    if (this.inFlight.has(orderNo)) {
      return { ok: false, outcome: 'in_flight', skipped: true, error: '该订单正在查询中', order };
    }
    this.inFlight.add(orderNo);
    const started = Date.now();

    try {
      const result = await this.provider.query(order);
      const finished = this.clock();
      const durationMs = Date.now() - started;
      this.saveQueryResult(order, {
        source,
        result,
        durationMs,
        error: null,
        attemptNo: order.query_attempts + 1,
        at: finished,
      });

      let outcome;
      if (result.state === 'paid') {
        this.completePaid(orderNo, {
          tradeNo: result.tradeNo,
          buyerId: result.buyerId,
          paidAt: result.paidAt,
          source,
        });
        outcome = 'paid';
      } else if (result.state === 'failed') {
        this.completeFailed(orderNo, {
          status: 'failed',
          reason: result.message || '支付宝交易已关闭',
          source,
        });
        outcome = 'failed';
      } else if (allowFinal && new Date(order.expires_at).getTime() <= finished.getTime()) {
        this.completeFailed(orderNo, {
          status: 'expired',
          reason: '订单超时未支付',
          source,
        });
        outcome = 'expired';
      } else {
        this.scheduleNextQuery(orderNo, order.query_attempts + 1, finished);
        outcome = 'pending';
      }

      this.audit({
        actor,
        action: 'order.query',
        orderNo,
        ip,
        detail: {
          source,
          outcome,
          providerStatus: result.providerStatus,
          providerCode: result.code,
          durationMs,
        },
      });
      return { ok: true, outcome, result, order: this.getByNo(orderNo) };
    } catch (error) {
      const finished = this.clock();
      const durationMs = Date.now() - started;
      this.saveQueryResult(order, {
        source,
        result: null,
        durationMs,
        error,
        attemptNo: order.query_attempts + 1,
        at: finished,
      });

      let outcome = 'error';
      if (allowFinal && new Date(order.expires_at).getTime() <= finished.getTime()) {
        this.completeFailed(orderNo, {
          status: 'expired',
          reason: `订单已超时，最终查单失败：${shorten(error.message, 160)}`,
          source,
        });
        outcome = 'expired';
      } else {
        this.scheduleNextQuery(orderNo, order.query_attempts + 1, finished);
      }

      this.audit({
        actor,
        action: 'order.query_failed',
        orderNo,
        ip,
        detail: { source, error: shorten(error.message, 300), durationMs },
      });
      this.logger.warn('支付宝查单失败', { orderNo, source, error, durationMs });
      return {
        ok: false,
        outcome,
        error: shorten(error.message || '查单失败', 300),
        order: this.getByNo(orderNo),
      };
    } finally {
      this.inFlight.delete(orderNo);
    }
  }

  saveQueryResult(order, { source, result, durationMs, error, attemptNo, at }) {
    const providerStatus = result?.providerStatus ?? null;
    const providerCode = result?.code ?? error?.providerCode ?? null;
    const providerMessage = result?.message ?? error?.message ?? null;
    const tradeNo = result?.tradeNo ?? null;
    const raw = result?.raw ?? error?.raw ?? null;
    const rawText = raw ? String(raw).slice(0, 12000) : null;

    transaction(this.db, () => {
      this.db.prepare(`
        INSERT INTO payment_queries
          (order_no, source, attempt_no, provider_status, provider_code, provider_message,
           trade_no, duration_ms, raw_response, error, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        order.order_no,
        source,
        attemptNo,
        providerStatus,
        providerCode,
        providerMessage,
        tradeNo,
        durationMs,
        rawText,
        error ? shorten(error.message, 1000) : null,
        at.toISOString(),
      );
      this.db.prepare(`
        UPDATE orders
        SET query_attempts = query_attempts + 1,
            last_query_at = ?,
            last_error = ?,
            updated_at = ?
        WHERE order_no = ?
      `).run(at.toISOString(), error ? shorten(error.message, 500) : null, at.toISOString(), order.order_no);
    });
  }

  scheduleNextQuery(orderNo, attemptNo, from) {
    const delays = [2000, 4000, 8000, 15000, 30000, 60000];
    const delay = Math.min(
      delays[Math.min(Math.max(0, attemptNo - 1), delays.length - 1)],
      this.config.polling.maxDelayMs,
    );
    const current = this.getByNo(orderNo);
    if (!current || current.status !== 'pending') return;
    let next = new Date(from.getTime() + delay);
    const expires = new Date(current.expires_at);
    if (from < expires && next > expires) next = expires;
    this.db.prepare(`
      UPDATE orders SET next_query_at = ?, updated_at = ? WHERE order_no = ?
    `).run(next.toISOString(), from.toISOString(), orderNo);
  }

  /**
   * 幂等确认支付成功。状态更新和回调入队同事务：
   * 进程崩溃也不会出现“已支付但没有回调记录”。
   */
  completePaid(orderNo, { tradeNo = null, buyerId = null, paidAt = null, source = 'query' } = {}) {
    const now = this.clock().toISOString();
    const normalizedPaidAt = safeDateIso(paidAt) ?? now;
    let changed = false;
    let updated;

    transaction(this.db, () => {
      const result = this.db.prepare(`
        UPDATE orders
        SET status = 'paid',
            provider_trade_no = COALESCE(?, provider_trade_no),
            buyer_id = COALESCE(?, buyer_id),
            paid_at = COALESCE(paid_at, ?),
            closed_at = NULL,
            last_error = NULL,
            updated_at = ?
        WHERE order_no = ? AND status != 'paid'
      `).run(tradeNo, buyerId, normalizedPaidAt, now, orderNo);
      changed = result.changes > 0;
      updated = this.getByNo(orderNo);
      if (changed && updated) {
        this.notifications.queueForOrder(updated, 'payment.succeeded');
      }
    });

    if (changed) {
      this.audit({ actor: 'system', action: 'order.paid', orderNo, detail: { source, tradeNo } });
      this.logger.info('订单已确认支付', { orderNo, source, tradeNo });
    }
    return { changed, order: updated ?? this.getByNo(orderNo) };
  }

  /** 幂等标记失败/超时；只允许从 pending 迁移，已支付订单不会被覆盖。 */
  completeFailed(orderNo, { status = 'failed', reason = '', source = 'query' } = {}) {
    if (!['failed', 'expired'].includes(status)) throw new Error('completeFailed 状态非法');
    const now = this.clock().toISOString();
    let changed = false;
    let updated;

    transaction(this.db, () => {
      const result = this.db.prepare(`
        UPDATE orders
        SET status = ?, closed_at = ?, last_error = ?, updated_at = ?
        WHERE order_no = ? AND status = 'pending'
      `).run(status, now, shorten(reason || '支付未完成', 500), now, orderNo);
      changed = result.changes > 0;
      updated = this.getByNo(orderNo);
      if (changed && updated) {
        this.notifications.queueForOrder(updated, 'payment.failed', { reason: reason || '支付未完成' });
      }
    });

    if (changed) {
      this.audit({ actor: 'system', action: 'order.failed', orderNo, detail: { status, source, reason } });
      this.logger.info('订单已标记未支付', { orderNo, status, source, reason });
    }
    return { changed, order: updated ?? this.getByNo(orderNo) };
  }

  async processDueOrders(limit = null) {
    const now = this.clock().toISOString();
    const rows = this.db.prepare(`
      SELECT order_no, expires_at FROM orders
      WHERE status = 'pending' AND next_query_at <= ?
      ORDER BY next_query_at ASC
      LIMIT ?
    `).all(now, limit ?? this.config.polling.maxPerTick);

    for (const row of rows) {
      const expired = new Date(row.expires_at).getTime() <= this.clock().getTime();
      await this.queryOrder(row.order_no, {
        source: expired ? 'scheduler_final' : 'scheduler',
        actor: 'poll-worker',
        allowFinal: expired,
      });
    }
    return rows.length;
  }

  markMockOutcome(orderNo, outcome, { actor = 'customer', ip = null } = {}) {
    const order = this.mustGet(orderNo);
    if (order.status !== 'pending') return order;
    this.provider.setOutcome(orderNo, outcome);
    this.requestImmediateQuery(orderNo);
    this.audit({
      actor,
      action: 'mock.outcome',
      orderNo,
      ip,
      detail: { outcome },
    });
    return this.getByNo(orderNo);
  }

  listOrders({ status = '', q = '', page = 1, pageSize = 20 } = {}) {
    const where = [];
    const params = [];
    if (['pending', 'paid', 'failed', 'expired', 'closed'].includes(status)) {
      where.push('o.status = ?');
      params.push(status);
    }
    if (q) {
      where.push('(o.order_no LIKE ? OR o.subject LIKE ? OR o.provider_trade_no LIKE ?)');
      const like = `%${q}%`;
      params.push(like, like, like);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = this.db.prepare(`SELECT COUNT(*) AS c FROM orders o ${whereSql}`).get(...params).c;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(Math.max(1, page), pages);
    const items = this.db.prepare(`
      SELECT o.*,
        (SELECT n.status FROM outbound_notifications n
         WHERE n.order_no = o.order_no ORDER BY n.id DESC LIMIT 1) AS latest_notify_status
      FROM orders o
      ${whereSql}
      ORDER BY o.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, pageSize, (safePage - 1) * pageSize);
    return { items, total, page: safePage, pageSize, pages };
  }

  detail(orderNo) {
    const order = this.getByNo(orderNo);
    if (!order) return null;
    const queries = this.db.prepare(
      'SELECT * FROM payment_queries WHERE order_no = ? ORDER BY id DESC LIMIT 100',
    ).all(orderNo);
    const inbound = this.db.prepare(
      'SELECT * FROM provider_notifications WHERE order_no = ? ORDER BY id DESC LIMIT 50',
    ).all(orderNo);
    const outbound = this.notifications.listForOrder(orderNo).map((n) => ({
      ...n,
      attempts: this.notifications.attempts(n.id),
    }));
    const audit = this.db.prepare(
      'SELECT * FROM audit_logs WHERE order_no = ? ORDER BY id DESC LIMIT 50',
    ).all(orderNo);
    return { order, queries, inbound, outbound, audit };
  }

  dashboard() {
    const statusRows = this.db.prepare(
      'SELECT status, COUNT(*) AS c, COALESCE(SUM(amount_cents), 0) AS amount FROM orders GROUP BY status',
    ).all();
    const status = Object.fromEntries(statusRows.map((r) => [r.status, { count: r.c, amount: r.amount }]));
    const totalOrders = statusRows.reduce((sum, r) => sum + r.c, 0);
    const paid = status.paid?.count ?? 0;
    const today = this.db.prepare(`
      SELECT COUNT(*) AS c, COALESCE(SUM(amount_cents), 0) AS amount
      FROM orders WHERE status = 'paid' AND paid_at >= ?
    `).get(startOfTodayIso(this.clock()));
    const recentOrders = this.db.prepare(`
      SELECT o.*,
        (SELECT n.status FROM outbound_notifications n
         WHERE n.order_no = o.order_no ORDER BY n.id DESC LIMIT 1) AS latest_notify_status
      FROM orders o ORDER BY o.id DESC LIMIT 8
    `).all();
    const recentNotifications = this.notifications.list({ page: 1, pageSize: 8 }).items;
    const lastQuery = this.db.prepare(
      'SELECT * FROM payment_queries ORDER BY id DESC LIMIT 1',
    ).get();
    const dueCount = this.db.prepare(
      "SELECT COUNT(*) AS c FROM orders WHERE status = 'pending' AND next_query_at <= ?",
    ).get(this.clock().toISOString()).c;
    return {
      status,
      totalOrders,
      paid,
      today: { count: today.c, amount: today.amount },
      totalRevenue: status.paid?.amount ?? 0,
      recentOrders,
      recentNotifications,
      lastQuery,
      dueCount,
      notificationStats: this.notifications.stats(),
    };
  }

  listQueries({ page = 1, pageSize = 50, orderNo = '' } = {}) {
    const where = [];
    const params = [];
    if (orderNo) {
      where.push('q.order_no = ?');
      params.push(orderNo);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = this.db.prepare(`SELECT COUNT(*) AS c FROM payment_queries q ${whereSql}`).get(...params).c;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(Math.max(1, page), pages);
    const items = this.db.prepare(`
      SELECT q.*, o.subject, o.amount_cents
      FROM payment_queries q LEFT JOIN orders o ON o.order_no = q.order_no
      ${whereSql} ORDER BY q.id DESC LIMIT ? OFFSET ?
    `).all(...params, pageSize, (safePage - 1) * pageSize);
    return { items, total, page: safePage, pageSize, pages };
  }

  listInbound({ page = 1, pageSize = 50, orderNo = '' } = {}) {
    const where = [];
    const params = [];
    if (orderNo) {
      where.push('order_no = ?');
      params.push(orderNo);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = this.db.prepare(`SELECT COUNT(*) AS c FROM provider_notifications ${whereSql}`).get(...params).c;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(Math.max(1, page), pages);
    const items = this.db.prepare(`
      SELECT * FROM provider_notifications ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?
    `).all(...params, pageSize, (safePage - 1) * pageSize);
    return { items, total, page: safePage, pageSize, pages };
  }

  listAudit({ page = 1, pageSize = 50, orderNo = '' } = {}) {
    const where = [];
    const params = [];
    if (orderNo) {
      where.push('order_no = ?');
      params.push(orderNo);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = this.db.prepare(`SELECT COUNT(*) AS c FROM audit_logs ${whereSql}`).get(...params).c;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(Math.max(1, page), pages);
    const items = this.db.prepare(`
      SELECT * FROM audit_logs ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?
    `).all(...params, pageSize, (safePage - 1) * pageSize);
    return { items, total, page: safePage, pageSize, pages };
  }

  logInboundNotification({ orderNo, verified, appId, tradeStatus, result, reason, ip, rawBody }) {
    this.db.prepare(`
      INSERT INTO provider_notifications
        (order_no, provider, verified, app_id, trade_status, processing_result, reason, remote_ip, raw_body, created_at)
      VALUES (?, 'alipay', ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      orderNo || null,
      verified ? 1 : 0,
      appId || null,
      tradeStatus || null,
      result,
      reason || null,
      ip || null,
      rawBody || null,
      this.clock().toISOString(),
    );
  }

  audit({ actor, action, orderNo = null, detail = null, ip = null }) {
    try {
      this.db.prepare(`
        INSERT INTO audit_logs (actor, action, order_no, detail_json, ip, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        actor,
        action,
        orderNo,
        detail ? JSON.stringify(detail) : null,
        ip,
        this.clock().toISOString(),
      );
    } catch (error) {
      this.logger.warn('审计日志写入失败', { error, action, orderNo });
    }
  }

  amountLabel(order) {
    return `¥${formatCents(order.amount_cents)}`;
  }
}
