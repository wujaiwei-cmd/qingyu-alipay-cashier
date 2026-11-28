import { AlipaySdk } from 'alipay-sdk';
import { ProviderError } from '../util/errors.js';
import { formatCents } from '../util/money.js';

function toIsoFromAlipay(value) {
  if (!value) return null;
  const normalized = String(value).replace(' ', 'T');
  const date = new Date(`${normalized}+08:00`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function truncate(value, max = 12000) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max)}…[truncated]` : text;
}

/**
 * 支付宝官方 OpenAPI 适配器。
 * 使用官方 alipay-sdk 处理 RSA2 签名、页面链接生成、响应验签和异步通知验签。
 * 只对接“电脑网站支付 / 手机网站支付”，不涉及任何个人转账或银行卡代收。
 */
export class AlipayProvider {
  constructor({ config, logger }) {
    this.name = 'alipay';
    this.config = config;
    this.logger = logger;
    this.sdk = new AlipaySdk({
      appId: config.alipay.appId,
      privateKey: config.alipay.privateKey,
      alipayPublicKey: config.alipay.publicKey,
      gateway: config.alipay.gateway,
      signType: 'RSA2',
      // 兼容支付宝密钥工具导出的 PKCS#1 与应用自己生成的 PKCS#8。
      keyType: /BEGIN RSA PRIVATE KEY/.test(config.alipay.privateKey) ? 'PKCS1' : 'PKCS8',
      timeout: config.alipay.timeoutMs,
      camelcase: true,
    });
  }

  productMethod() {
    return this.config.alipay.product === 'wap'
      ? { method: 'alipay.trade.wap.pay', productCode: 'QUICK_WAP_WAY' }
      : { method: 'alipay.trade.page.pay', productCode: 'FAST_INSTANT_TRADE_PAY' };
  }

  /**
   * 生成支付宝官方收银台跳转链接。此步骤不发起网络请求。
   * out_trade_no 复用订单号，重复进入收银台不会生成新订单。
   */
  async createCheckout(order, { baseUrl }) {
    const { method, productCode } = this.productMethod();
    const bizContent = {
      outTradeNo: order.order_no,
      totalAmount: formatCents(order.amount_cents),
      subject: order.subject,
      productCode,
      timeoutExpress: `${Math.max(1, Math.ceil(this.config.polling.orderTtlMs / 60000))}m`,
    };
    if (this.config.alipay.product === 'wap') {
      bizContent.quitUrl = `${baseUrl}/order/${encodeURIComponent(order.order_no)}`;
    }

    const params = {
      method: 'GET',
      bizContent,
      notifyUrl: `${baseUrl}/api/alipay/notify`,
      returnUrl: `${baseUrl}/payment/return`,
    };
    try {
      const url = this.sdk.pageExec(method, params);
      return { redirectUrl: url, kind: 'alipay' };
    } catch (error) {
      throw new ProviderError(`生成支付宝支付链接失败：${error.message}`, { cause: error });
    }
  }

  /**
   * 主动查单。这是回调之外的第二条确认通道，也是定时轮询的核心。
   * @returns {Promise<{state:'pending'|'paid'|'failed', providerStatus:string, code:string, message:string, tradeNo?:string, buyerId?:string, paidAt?:string, raw:string}>}
   */
  async query(order) {
    let result;
    try {
      result = await this.sdk.exec(
        'alipay.trade.query',
        { bizContent: { outTradeNo: order.order_no } },
        { validateSign: true },
      );
    } catch (error) {
      throw new ProviderError(`查询支付宝订单失败：${error.message}`, {
        providerCode: error.code ?? null,
        raw: error.responseDataRaw ?? null,
        cause: error,
      });
    }

    const raw = truncate(result);
    const code = String(result.code ?? '');
    const subCode = String(result.subCode ?? '');
    const message = String(result.subMsg ?? result.msg ?? '');

    if (code !== '10000') {
      // 用户尚未真正进入支付宝收银台时，查单会返回交易不存在；按待支付处理。
      if (subCode === 'ACQ.TRADE_NOT_EXIST') {
        return {
          state: 'pending',
          providerStatus: subCode,
          code,
          message: message || '支付宝侧尚未创建交易',
          raw,
        };
      }
      throw new ProviderError(message || `支付宝查单返回 ${code}`, {
        providerCode: subCode || code,
        raw,
      });
    }

    const tradeStatus = String(result.tradeStatus ?? '');
    const base = {
      providerStatus: tradeStatus || 'UNKNOWN',
      code,
      message: message || 'Success',
      tradeNo: result.tradeNo ? String(result.tradeNo) : null,
      buyerId: result.buyerUserId ? String(result.buyerUserId) : null,
      raw,
    };

    if (tradeStatus === 'TRADE_SUCCESS' || tradeStatus === 'TRADE_FINISHED') {
      return {
        ...base,
        state: 'paid',
        paidAt: toIsoFromAlipay(result.gmtPayment) ?? new Date().toISOString(),
      };
    }
    if (tradeStatus === 'TRADE_CLOSED') {
      return { ...base, state: 'failed' };
    }
    return { ...base, state: 'pending' };
  }

  /** 验证支付宝异步通知的 RSA2 签名。SDK 会兼容带/不带 sign_type 两种历史格式。 */
  verifyNotify(body) {
    try {
      return this.sdk.checkNotifySignV2(body) === true;
    } catch (error) {
      this.logger.warn('支付宝异步通知验签异常', { error });
      return false;
    }
  }
}
