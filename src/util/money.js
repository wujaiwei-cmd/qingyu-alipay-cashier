export function formatCents(cents) {
  const n = Number(cents);
  if (!Number.isFinite(n)) return '0.00';
  return (n / 100).toFixed(2);
}

/**
 * 严格解析用户输入的金额，避免浮点误差和 "1e3" 之类的输入。
 * @returns {number} 分
 */
export function parseAmountToCents(input, { min = 1, max = 5000000 } = {}) {
  const raw = String(input ?? '').trim();
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(raw)) {
    throw new Error('金额格式不正确，请输入最多两位小数的金额');
  }
  const [yuan, fraction = ''] = raw.split('.');
  const cents = Number.parseInt(yuan, 10) * 100 + Number.parseInt(fraction.padEnd(2, '0') || '0', 10);
  if (!Number.isSafeInteger(cents) || cents < min || cents > max) {
    throw new Error(`金额必须在 ${(min / 100).toFixed(2)} 至 ${(max / 100).toFixed(2)} 元之间`);
  }
  return cents;
}

/** 将支付宝返回的 "9.90" 转为 990，并拒绝异常格式。 */
export function amountStringToCents(value) {
  const raw = String(value ?? '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return null;
  const [yuan, fraction = ''] = raw.split('.');
  return Number.parseInt(yuan, 10) * 100 + Number.parseInt(fraction.padEnd(2, '0') || '0', 10);
}
