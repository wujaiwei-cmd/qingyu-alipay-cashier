import { formatCents } from '../util/money.js';
import { newMockTradeNo } from '../util/ids.js';

/**
 * 本地模拟支付宝，只用于演示/自动化测试。
 * 真实资金链路必须使用 AlipayProvider。模拟器页面会明确标注“本地模拟”。
 */
export class MockProvider {
  constructor({ db, config, logger }) {
    this.name = 'alipay-mock';
    this.db = db;
    this.config = config;
    this.logger = logger;
  }

  async createCheckout(order, { baseUrl, accessToken }) {
    const url = new URL(`/mock/cashier/${encodeURIComponent(order.order_no)}`, baseUrl);
    url.searchParams.set('token', accessToken);
    return { redirectUrl: url.toString(), kind: 'mock' };
  }

  async query(order) {
    const row = this.db.prepare('SELECT * FROM mock_trades WHERE order_no = ?').get(order.order_no);
    if (!row) {
      return {
        state: 'pending',
        providerStatus: 'WAIT_BUYER_PAY',
        code: '10000',
        message: '模拟交易尚未支付',
        raw: JSON.stringify({ mock: true, trade_status: 'WAIT_BUYER_PAY' }),
      };
    }
    if (row.state === 'paid') {
      return {
        state: 'paid',
        providerStatus: 'TRADE_SUCCESS',
        code: '10000',
        message: '模拟支付成功',
        tradeNo: row.trade_no,
        buyerId: row.buyer_id,
        paidAt: row.paid_at,
        raw: JSON.stringify({ mock: true, trade_status: 'TRADE_SUCCESS', trade_no: row.trade_no }),
      };
    }
    return {
      state: 'failed',
      providerStatus: 'TRADE_CLOSED',
      code: '10000',
      message: '模拟支付失败/关闭',
      tradeNo: row.trade_no,
      raw: JSON.stringify({ mock: true, trade_status: 'TRADE_CLOSED', trade_no: row.trade_no }),
    };
  }

  /** 供模拟收银台写入交易结果；真实模式不存在此方法调用。 */
  setOutcome(orderNo, outcome) {
    const state = outcome === 'success' ? 'paid' : 'failed';
    const tradeNo = newMockTradeNo();
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO mock_trades (order_no, state, trade_no, buyer_id, paid_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(order_no) DO UPDATE SET
        state = excluded.state,
        trade_no = excluded.trade_no,
        buyer_id = excluded.buyer_id,
        paid_at = excluded.paid_at,
        updated_at = excluded.updated_at
    `).run(orderNo, state, tradeNo, '2088000000000000', state === 'paid' ? now : null, now);
    this.logger.info('模拟交易状态已写入', { orderNo, state, tradeNo });
    return { state, tradeNo };
  }

  verifyNotify() {
    return false;
  }
}
