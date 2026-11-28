/**
 * 两个互不阻塞的后台循环：
 * 1) 定时查单（核心支付状态确认）；
 * 2) 投递商户回调（失败自动退避重试）。
 * 采用递归 setTimeout 而不是 setInterval，避免上一轮未结束就重入。
 */
export function startWorkers({ config, logger, orders, notifications }) {
  let stopped = false;
  let polling = false;
  let delivering = false;
  let pollTimer = null;
  let deliverTimer = null;

  notifications.recoverStuck();

  async function pollTick() {
    if (stopped) return;
    if (!polling) {
      polling = true;
      try {
        const count = await orders.processDueOrders();
        if (count > 0) logger.debug('定时查单完成', { count });
      } catch (error) {
        logger.error('定时查单循环异常', { error });
      } finally {
        polling = false;
      }
    }
    if (!stopped) {
      pollTimer = setTimeout(pollTick, Math.max(500, config.polling.intervalMs));
    }
  }

  async function deliverTick() {
    if (stopped) return;
    if (!delivering) {
      delivering = true;
      try {
        await notifications.deliverDue(10);
      } catch (error) {
        logger.error('商户回调循环异常', { error });
      } finally {
        delivering = false;
      }
    }
    if (!stopped) {
      deliverTimer = setTimeout(deliverTick, Math.max(500, Math.min(2000, config.polling.intervalMs)));
    }
  }

  pollTimer = setTimeout(pollTick, 250);
  deliverTimer = setTimeout(deliverTick, 400);

  return {
    stop() {
      stopped = true;
      if (pollTimer) clearTimeout(pollTimer);
      if (deliverTimer) clearTimeout(deliverTimer);
    },
  };
}
