import { createHmac } from 'node:crypto';
import { newEventId } from '../util/ids.js';
import { formatCents } from '../util/money.js';
import { transaction } from '../db.js';

export function computeWebhookSignature(secret, timestamp, body) {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

function validHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function truncate(value, max = 4000) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max)}…[truncated]` : text;
}

/**
 * 商户回调 outbox。
 * - 与订单状态变更在同一事务中落库，避免“订单已支付但回调丢失”。
 * - 每次投递单独记录 HTTP 状态、耗时、响应片段。
 * - 失败按 5s/15s/60s/5min/15min 指数退避，达到上限后可在后台手动重发。
 */
export class NotificationService {
  constructor({ db, config, logger, fetchImpl = fetch, clock = () => new Date() }) {
    this.db = db;
    this.config = config;
    this.logger = logger;
    this.fetchImpl = fetchImpl;
    this.clock = clock;
    this.inFlight = new Set();
  }

  queueForOrder(order, eventType, { reason = null } = {}) {
    const now = this.clock().toISOString();
    const eventId = newEventId();
    const targetUrl = this.config.webhook.url;
    const configured = Boolean(targetUrl) && validHttpUrl(targetUrl);
    const payload = {
      id: eventId,
      event: eventType,
      created_at: now,
      data: {
        order_no: order.order_no,
        subject: order.subject,
        amount: formatCents(order.amount_cents),
        amount_cents: order.amount_cents,
        currency: order.currency,
        status: order.status,
        provider: order.provider,
        provider_trade_no: order.provider_trade_no ?? null,
        paid_at: order.paid_at ?? null,
        failure_reason: reason ?? null,
      },
    };
    const payloadJson = JSON.stringify(payload);

    this.db.prepare(`
      INSERT OR IGNORE INTO outbound_notifications
        (event_id, order_no, event_type, target_url, payload_json, status,
         attempt_count, next_attempt_at, last_error, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
    `).run(
      eventId,
      order.order_no,
      eventType,
      targetUrl || '',
      payloadJson,
      configured ? 'pending' : 'skipped',
      now,
      configured ? null : '未配置有效的 MERCHANT_NOTIFY_URL',
      now,
      now,
    );

    const row = this.db.prepare(
      'SELECT * FROM outbound_notifications WHERE order_no = ? AND event_type = ?',
    ).get(order.order_no, eventType);
    if (row && row.status === 'pending') {
      this.logger.info('商户回调已入队', { orderNo: order.order_no, eventType, eventId: row.event_id });
    }
    return row;
  }

  list({ status = '', page = 1, pageSize = 20 } = {}) {
    const where = [];
    const params = [];
    if (status) {
      where.push('status = ?');
      params.push(status);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = this.db.prepare(`SELECT COUNT(*) AS c FROM outbound_notifications ${whereSql}`).get(...params).c;
    const offset = (page - 1) * pageSize;
    const items = this.db.prepare(`
      SELECT n.*, o.subject, o.amount_cents
      FROM outbound_notifications n
      LEFT JOIN orders o ON o.order_no = n.order_no
      ${whereSql.replace(/\bstatus\b/g, 'n.status')}
      ORDER BY n.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, pageSize, offset);
    return { items, total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)) };
  }

  listForOrder(orderNo) {
    return this.db.prepare(
      'SELECT * FROM outbound_notifications WHERE order_no = ? ORDER BY id DESC',
    ).all(orderNo);
  }

  get(id) {
    return this.db.prepare('SELECT * FROM outbound_notifications WHERE id = ?').get(id);
  }

  attempts(notificationId) {
    return this.db.prepare(
      'SELECT * FROM notification_attempts WHERE notification_id = ? ORDER BY id DESC',
    ).all(notificationId);
  }

  retry(id) {
    const now = this.clock().toISOString();
    const row = this.get(id);
    if (!row) return null;
    if (!validHttpUrl(row.target_url)) {
      this.db.prepare(`
        UPDATE outbound_notifications
        SET status = 'skipped', last_error = ?, updated_at = ?
        WHERE id = ?
      `).run('回调地址无效，请检查 MERCHANT_NOTIFY_URL', now, id);
      return this.get(id);
    }
    // 手动重发不重置 attempt_count：保留累计尝试次数，便于日志逐次追溯。
    this.db.prepare(`
      UPDATE outbound_notifications
      SET status = 'pending', next_attempt_at = ?,
          last_error = NULL, updated_at = ?
      WHERE id = ?
    `).run(now, now, id);
    this.logger.info('商户回调已手动重置', { notificationId: id, orderNo: row.order_no });
    return this.get(id);
  }

  recoverStuck() {
    const cutoff = new Date(this.clock().getTime() - 10 * 60 * 1000).toISOString();
    const result = this.db.prepare(`
      UPDATE outbound_notifications
      SET status = 'pending', next_attempt_at = ?, updated_at = ?
      WHERE status = 'delivering' AND updated_at < ?
    `).run(this.clock().toISOString(), this.clock().toISOString(), cutoff);
    if (result.changes > 0) {
      this.logger.warn('恢复了卡在 delivering 状态的回调', { count: result.changes });
    }
    return result.changes;
  }

  async deliverDue(limit = 10) {
    const now = this.clock().toISOString();
    const rows = this.db.prepare(`
      SELECT id FROM outbound_notifications
      WHERE status = 'pending' AND next_attempt_at <= ?
      ORDER BY next_attempt_at ASC
      LIMIT ?
    `).all(now, limit);

    const results = [];
    for (const row of rows) {
      if (this.inFlight.has(row.id)) continue;
      this.inFlight.add(row.id);
      try {
        results.push(await this.deliverOne(row.id));
      } catch (error) {
        this.logger.error('回调投递出现未处理异常', { notificationId: row.id, error });
        results.push({ id: row.id, ok: false, error: error.message });
      } finally {
        this.inFlight.delete(row.id);
      }
    }
    return results;
  }

  async deliverOne(id) {
    const claimedAt = this.clock();
    const claim = this.db.prepare(`
      UPDATE outbound_notifications
      SET status = 'delivering', attempt_count = attempt_count + 1, updated_at = ?
      WHERE id = ? AND status = 'pending'
    `).run(claimedAt.toISOString(), id);
    if (claim.changes === 0) return { id, skipped: true };

    const row = this.get(id);
    if (!row) return { id, skipped: true };
    const attemptNo = row.attempt_count;
    const target = row.target_url;
    const body = row.payload_json;
    const timestamp = Math.floor(claimedAt.getTime() / 1000);
    const signature = computeWebhookSignature(this.config.webhook.secret, timestamp, body);
    const started = Date.now();
    let httpStatus = null;
    let responseBody = '';
    let errorMessage = null;

    try {
      const response = await this.fetchImpl(target, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'user-agent': 'QingyuPay-Webhook/1.0',
          'x-webhook-id': row.event_id,
          'x-webhook-event': row.event_type,
          'x-webhook-timestamp': String(timestamp),
          'x-webhook-signature': `sha256=${signature}`,
        },
        body,
        signal: AbortSignal.timeout(this.config.webhook.timeoutMs),
      });
      httpStatus = response.status;
      responseBody = truncate(await response.text());
      if (!response.ok) {
        errorMessage = `HTTP ${response.status}`;
      }
    } catch (error) {
      errorMessage = error.name === 'TimeoutError' ? '回调请求超时' : error.message;
    }

    const durationMs = Date.now() - started;
    const finishedAt = this.clock();
    const ok = httpStatus !== null && httpStatus >= 200 && httpStatus < 300;
    const willRetry = !ok && attemptNo < this.config.webhook.maxAttempts;
    const delays = this.config.webhook.retryDelaysMs;
    const nextDelay = delays[Math.min(Math.max(0, attemptNo - 1), delays.length - 1)];

    transaction(this.db, () => {
      this.db.prepare(`
        INSERT INTO notification_attempts
          (notification_id, attempt_no, http_status, duration_ms, response_body, error, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(id, attemptNo, httpStatus, durationMs, responseBody || null, errorMessage, finishedAt.toISOString());

      if (ok) {
        this.db.prepare(`
          UPDATE outbound_notifications
          SET status = 'success', last_http_status = ?, last_response = ?,
              last_error = NULL, delivered_at = ?, updated_at = ?
          WHERE id = ?
        `).run(httpStatus, responseBody, finishedAt.toISOString(), finishedAt.toISOString(), id);
      } else {
        this.db.prepare(`
          UPDATE outbound_notifications
          SET status = ?, last_http_status = ?, last_response = ?, last_error = ?,
              next_attempt_at = ?, updated_at = ?
          WHERE id = ?
        `).run(
          willRetry ? 'pending' : 'failed',
          httpStatus,
          responseBody || null,
          errorMessage,
          new Date(finishedAt.getTime() + nextDelay).toISOString(),
          finishedAt.toISOString(),
          id,
        );
      }
    });

    if (ok) {
      this.logger.info('商户回调投递成功', { notificationId: id, orderNo: row.order_no, httpStatus, durationMs });
    } else {
      this.logger.warn('商户回调投递失败', {
        notificationId: id,
        orderNo: row.order_no,
        httpStatus,
        error: errorMessage,
        willRetry,
      });
    }
    return { id, ok, httpStatus, willRetry, error: errorMessage };
  }

  stats() {
    const rows = this.db.prepare(
      'SELECT status, COUNT(*) AS c FROM outbound_notifications GROUP BY status',
    ).all();
    return Object.fromEntries(rows.map((r) => [r.status, r.c]));
  }
}
