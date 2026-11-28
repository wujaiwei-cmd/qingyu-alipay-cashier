const TZ = 'Asia/Shanghai';

export function nowIso(date = new Date()) {
  return date.toISOString();
}

export function addMs(date, ms) {
  return new Date(date.getTime() + ms);
}

export function isPast(iso, at = new Date()) {
  return new Date(iso).getTime() <= at.getTime();
}

function shanghaiParts(date) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  return Object.fromEntries(formatter.formatToParts(date).filter((p) => p.type !== 'literal').map((p) => [p.type, p.value]));
}

/** 固定输出 YYYY-MM-DD HH:mm:ss（Asia/Shanghai），空值显示破折号。 */
export function formatDateTime(value, empty = '—') {
  if (!value) return empty;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return empty;
  const p = shanghaiParts(date);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

export function formatDate(value) {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const p = shanghaiParts(date);
  return `${p.year}-${p.month}-${p.day}`;
}

export function shanghaiStamp(date = new Date()) {
  const p = shanghaiParts(date);
  return `${p.year}${p.month}${p.day}${p.hour}${p.minute}${p.second}`;
}

/** 今日 00:00（Asia/Shanghai）对应的 UTC ISO，用于统计今日收入。 */
export function startOfTodayIso(date = new Date()) {
  const p = shanghaiParts(date);
  return new Date(`${p.year}-${p.month}-${p.day}T00:00:00+08:00`).toISOString();
}

export function humanDuration(ms) {
  if (!Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}
