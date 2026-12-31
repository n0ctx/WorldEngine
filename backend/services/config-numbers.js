export function normalizePositiveInteger(value, fallback, { min = 1, max = 100000 } = {}) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

export function normalizeTemperature(value, fallback) {
  if (value == null) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(2, Math.max(0, number));
}

// 旧文件和新写入共用，避免小于 1 的正数经取整变成零轮一章或一页。
export function normalizeTurnSizes(config, defaults) {
  for (const [key, max] of [['chapter_turn_size', 1000], ['page_turn_size', 10000]]) {
    config[key] = normalizePositiveInteger(config[key], defaults[key], { max });
    // 留空继承对话设置。写作模式原本没有上限，保留已有的大整数。
    config.writing[key] = normalizePositiveInteger(config.writing[key], null, { max: Number.MAX_SAFE_INTEGER });
  }
}
