// 编辑器、写卡助手和实际掷骰共用；状态来源和输入报错留给调用方。
export const MIN_FACES = 2;
// crypto.randomInt 单次取值范围的上限（2^48 - 1）
export const MAX_FACES = 281_474_976_710_655;

export function parseDiceValue(json) {
  if (json == null) return null;
  let value;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof value === 'string' && value.trim()) value = Number(value);
  return Number.isFinite(value) ? value : null;
}

export function facesFromValue(value) {
  return Number.isFinite(value) && value >= MIN_FACES ? Math.min(Math.floor(value), MAX_FACES) : null;
}

export function facesFromDefault(json) {
  return facesFromValue(parseDiceValue(json));
}

export function isFaceNumber(value, min) {
  return Number.isSafeInteger(value) && value >= min && value <= MAX_FACES;
}

export function overlapsPrevious(previous, next) {
  return previous.max === null || previous.max >= next.min;
}

export function hitBand(bands, point) {
  return bands.find(({ min, max }) => point >= min && (max === null || point <= max));
}

export function bandPoints({ min, max }, faces) {
  return Math.max(0, Math.min(max ?? faces, faces) - min + 1);
}

export function bandChance(band, faces) {
  return faces ? bandPoints(band, faces) / faces : 0;
}

export function formatChance(chance, zero = '掷不到') {
  if (chance === 0) return zero;
  const percent = chance * 100;
  if (percent < 0.1) return '不到 0.1%';
  if (chance < 1 && percent >= 99.95) return '超过 99.9%';
  return `${Number(percent.toFixed(1))}%`;
}

/** 没有任何区间覆盖的点数段；bands 须已排序 */
export function findGaps(bands, faces) {
  const gaps = [];
  let next = 1;
  for (const band of bands) {
    if (band.min > faces) break;
    if (band.min > next) gaps.push({ min: next, max: band.min - 1 });
    next = band.max === null ? Infinity : band.max + 1;
  }
  if (next <= faces) gaps.push({ min: next, max: faces });
  return gaps;
}
