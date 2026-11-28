-- ============================================================
-- 运维查询与维护脚本（SQLite）
-- 默认不自动执行任何删除操作；请按注释确认后再运行。
-- ============================================================

-- 1) 今日支付成功汇总（Asia/Shanghai）
SELECT COUNT(*) AS paid_orders,
       printf('%.2f', COALESCE(SUM(amount_cents), 0) / 100.0) AS paid_yuan
FROM orders
WHERE status = 'paid'
  AND date(paid_at, '+8 hours') = date('now', '+8 hours');

-- 2) 待支付且已到查单时间的订单
SELECT order_no, subject, amount_cents, query_attempts, next_query_at, last_error
FROM orders
WHERE status = 'pending' AND next_query_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
ORDER BY next_query_at
LIMIT 50;

-- 3) 回调失败、需要人工处理
SELECT n.id, n.order_no, n.event_type, n.attempt_count, n.last_http_status, n.last_error, n.updated_at
FROM outbound_notifications n
WHERE n.status = 'failed'
ORDER BY n.updated_at DESC;

-- 4) 最近 24 小时验签失败或被拒绝的支付宝通知
SELECT id, order_no, verified, trade_status, processing_result, reason, remote_ip, created_at
FROM provider_notifications
WHERE verified = 0 OR processing_result = 'rejected'
ORDER BY id DESC
LIMIT 100;

-- 5) 数据库完整性检查
PRAGMA integrity_check;

-- 6) 清理 90 天前已被拒绝的无效通知（先确认审计要求，再取消注释）
-- DELETE FROM provider_notifications
-- WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-90 days')
--   AND (verified = 0 OR processing_result = 'rejected');

-- 7) 清理 180 天前已送达的回调尝试明细（订单和通知主记录保留）
-- DELETE FROM notification_attempts
-- WHERE notification_id IN (
--   SELECT id FROM outbound_notifications
--   WHERE status = 'success' AND delivered_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-180 days')
-- );
