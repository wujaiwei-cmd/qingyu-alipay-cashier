-- ============================================================
-- 青屿收银台 · SQLite schema
-- 适用于 Node.js 24 内置的 node:sqlite（无需额外数据库驱动）
-- 所有时间均为 UTC ISO-8601 字符串，例如 2026-11-28T03:20:00.000Z
-- ============================================================

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

-- 商户订单。状态只允许通过服务层状态机迁移。
CREATE TABLE IF NOT EXISTS orders (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no         TEXT    NOT NULL UNIQUE,
  subject          TEXT    NOT NULL,
  amount_cents     INTEGER NOT NULL CHECK (amount_cents > 0),
  currency         TEXT    NOT NULL DEFAULT 'CNY',
  status           TEXT    NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'paid', 'failed', 'expired', 'closed')),
  provider         TEXT    NOT NULL DEFAULT 'alipay',
  provider_trade_no TEXT,
  buyer_id         TEXT,
  paid_at          TEXT,
  closed_at        TEXT,
  expires_at       TEXT    NOT NULL,
  query_attempts   INTEGER NOT NULL DEFAULT 0,
  next_query_at    TEXT    NOT NULL,
  last_query_at    TEXT,
  last_error       TEXT,
  created_at       TEXT    NOT NULL,
  updated_at       TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orders_due
  ON orders (status, next_query_at);
CREATE INDEX IF NOT EXISTS idx_orders_created
  ON orders (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_trade_no
  ON orders (provider_trade_no);

-- 每次主动查询支付宝都会写一条，包含成功和失败。
CREATE TABLE IF NOT EXISTS payment_queries (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no         TEXT    NOT NULL,
  source           TEXT    NOT NULL
                   CHECK (source IN ('create', 'scheduler', 'scheduler_final', 'manual', 'return', 'notify')),
  attempt_no       INTEGER NOT NULL,
  provider_status  TEXT,
  provider_code    TEXT,
  provider_message TEXT,
  trade_no         TEXT,
  http_status      INTEGER,
  duration_ms      INTEGER,
  raw_response     TEXT,
  error            TEXT,
  created_at       TEXT    NOT NULL,
  FOREIGN KEY (order_no) REFERENCES orders (order_no) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_queries_order
  ON payment_queries (order_no, id DESC);
CREATE INDEX IF NOT EXISTS idx_queries_created
  ON payment_queries (created_at DESC);

-- 支付宝异步通知原始记录（包括验签失败、金额不符等被拒绝的通知）。
CREATE TABLE IF NOT EXISTS provider_notifications (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no          TEXT,
  provider          TEXT    NOT NULL DEFAULT 'alipay',
  verified          INTEGER NOT NULL DEFAULT 0,
  app_id            TEXT,
  trade_status      TEXT,
  processing_result TEXT,
  reason            TEXT,
  remote_ip         TEXT,
  raw_body          TEXT,
  created_at        TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_provider_notifications_order
  ON provider_notifications (order_no, id DESC);
CREATE INDEX IF NOT EXISTS idx_provider_notifications_created
  ON provider_notifications (created_at DESC);

-- 发给商户服务端的回调（outbox 模式，与订单状态变更同事务写入）。
CREATE TABLE IF NOT EXISTS outbound_notifications (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id         TEXT    NOT NULL UNIQUE,
  order_no         TEXT    NOT NULL,
  event_type       TEXT    NOT NULL,
  target_url       TEXT    NOT NULL,
  payload_json     TEXT    NOT NULL,
  status           TEXT    NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'delivering', 'success', 'failed', 'skipped')),
  attempt_count    INTEGER NOT NULL DEFAULT 0,
  next_attempt_at  TEXT    NOT NULL,
  last_http_status INTEGER,
  last_error       TEXT,
  last_response    TEXT,
  delivered_at     TEXT,
  created_at       TEXT    NOT NULL,
  updated_at       TEXT    NOT NULL,
  UNIQUE (order_no, event_type),
  FOREIGN KEY (order_no) REFERENCES orders (order_no) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_outbound_due
  ON outbound_notifications (status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_outbound_order
  ON outbound_notifications (order_no, id DESC);

-- 每次 HTTP 投递尝试，便于逐次排查超时、非 2xx 等。
CREATE TABLE IF NOT EXISTS notification_attempts (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  notification_id INTEGER NOT NULL,
  attempt_no      INTEGER NOT NULL,
  http_status     INTEGER,
  duration_ms     INTEGER,
  response_body   TEXT,
  error           TEXT,
  created_at      TEXT    NOT NULL,
  FOREIGN KEY (notification_id) REFERENCES outbound_notifications (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_notification_attempts
  ON notification_attempts (notification_id, id DESC);

-- 后台关键操作审计。
CREATE TABLE IF NOT EXISTS audit_logs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  actor      TEXT    NOT NULL,
  action     TEXT    NOT NULL,
  order_no   TEXT,
  detail_json TEXT,
  ip         TEXT,
  created_at TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_created
  ON audit_logs (created_at DESC);

-- 仅演示模式使用：模拟支付宝侧的“交易状态”，真实模式不会写入。
CREATE TABLE IF NOT EXISTS mock_trades (
  order_no   TEXT PRIMARY KEY,
  state      TEXT NOT NULL CHECK (state IN ('paid', 'failed')),
  trade_no   TEXT,
  buyer_id   TEXT,
  paid_at    TEXT,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (order_no) REFERENCES orders (order_no) ON DELETE CASCADE
);
