import { AlipayProvider } from './alipay-provider.js';
import { MockProvider } from './mock-provider.js';

export function createPaymentProvider({ config, db, logger }) {
  if (config.paymentMode === 'alipay') {
    return new AlipayProvider({ config, logger });
  }
  return new MockProvider({ db, config, logger });
}
