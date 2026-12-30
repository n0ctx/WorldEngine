/** 骰子配置的前端规则：区间解析、概率、空档与预设。后端 services/dice-rules.js 是最终校验。 */

import { applyTemplateVars } from '../utils/template-vars.js';

export const MIN_FACES = 2;
export const MAX_FACES = 281_474_976_710_655;
/** 面数不超过它时，可以一键展开成每个点数一行 */
export const EXPAND_LIMIT = 20;
/** 启用的骰子最多可能注入的字数超过它时提醒 */
export const PROMPT_WARN_CHARS = 2000;

const INTEGER = /^\d+$/;

/** 文本 → 整数；空白返回 null，不是范围内的整数返回 NaN */
export function parseFaceNumber(text, min = 1) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return null;
  const value = INTEGER.test(trimmed) ? Number(trimmed) : NaN;
  return value >= min && value <= MAX_FACES ? value : NaN;
}

function rowError(min, max) {
  if (min === null) return '填写起点';
  if (Number.isNaN(min) || Number.isNaN(max)) return '要填大于 0 的整数';
  if (max !== null && max < min) return '终点不能小于起点';
  return '';
}

/**
 * 编辑器里的行 → 可保存的区间。errors 与 rows 一一对应，空串表示没问题。
 * @param {{ min: string, max: string, prompt: string }[]} rows
 */
export function parseBands(rows) {
  const parsed = rows.map((row, index) => {
    const min = parseFaceNumber(row.min);
    const max = parseFaceNumber(row.max);
    return { index, min, max, prompt: row.prompt, error: rowError(min, max) };
  });
  const sorted = parsed.filter((band) => !band.error).sort((a, b) => a.min - b.min);
  sorted.forEach((band, i) => {
    const previous = sorted[i - 1];
    if (previous && (previous.max === null || previous.max >= band.min)) {
      band.error = `与 ${formatBand(previous)} 重叠`;
    }
  });
  return {
    errors: parsed.map((band) => band.error),
    bands: sorted.filter((band) => !band.error).map(({ min, max, prompt }) => ({ min, max, prompt })),
  };
}

export function formatBand({ min, max }) {
  if (max === null) return `${min} 以上`;
  return min === max ? `${min}` : `${min}–${max}`;
}

/** 掷骰记录里展示的提示词：把变量换成实际内容。{{char}}、{{world}} 由后端在注入时替换，这里保留原文 */
export function fillPrompt(prompt, { value, faces, userName }) {
  return applyTemplateVars(prompt, { user: userName || '玩家', char: null, world: null })
    .replaceAll('{{点数}}', String(value)).replaceAll('{{面数}}', String(faces));
}

/** 在给定面数下掷中该区间的概率（0–1） */
export function bandChance({ min, max }, faces) {
  if (!faces || min > faces) return 0;
  return (Math.min(max ?? faces, faces) - min + 1) / faces;
}

export function formatChance(chance) {
  if (chance === 0) return '掷不到';
  const percent = chance * 100;
  if (percent < 0.1) return '不到 0.1%';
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

/** 每个点数一行，已有区间的提示词按点数带过去。超出当前面数的部分原样留下：面数跟随状态时，以后还掷得到 */
export function expandBands(bands, faces) {
  const beyond = bands.filter((band) => band.max === null || band.max > faces)
    .map(({ min, max, prompt }) => ({ min: String(Math.max(min, faces + 1)), max: max === null ? '' : String(max), prompt }));
  const points = Array.from({ length: faces }, (_, i) => {
    const point = i + 1;
    const band = bands.find((item) => point >= item.min && (item.max === null || point <= item.max));
    return { min: String(point), max: String(point), prompt: band?.prompt ?? '' };
  });
  return [...points, ...beyond];
}

/** 状态字段的初始值换成面数；取不到可用的数时返回 null */
export function facesFromDefault(json) {
  let value;
  try {
    value = JSON.parse(json ?? 'null');
  } catch {
    return null;
  }
  if (typeof value === 'string' && value.trim()) value = Number(value);
  const faces = typeof value === 'number' ? Math.min(Math.floor(value), MAX_FACES) : NaN;
  return faces >= MIN_FACES ? faces : null;
}

/** 启用的骰子在最坏情况下一轮会注入多少字 */
export function maxPromptChars(dice) {
  return dice.filter((die) => die.enabled)
    .reduce((sum, die) => sum + Math.max(0, ...die.bands.map((band) => band.prompt.length)), 0);
}

export function eventPreset() {
  return {
    name: '随机事件',
    trigger_mode: 'auto',
    face_source: 'fixed',
    faces: 20,
    field_id: null,
    bands: [
      { min: 1, max: 1, prompt: '本轮发生一件对玩家不利的意外，让局面变得更麻烦。' },
      { min: 20, max: 20, prompt: '本轮出现一次意料之外的好运，让玩家得到实际的好处。' },
    ],
  };
}

/** fieldId：默认绑定的数值状态；没有数值状态时用固定 20 面 */
export function checkPreset(fieldId = null) {
  return {
    name: '能力判定',
    trigger_mode: 'manual',
    face_source: fieldId ? 'persona_state' : 'fixed',
    faces: 20,
    field_id: fieldId,
    bands: [
      { min: 1, max: 5, prompt: '玩家这次的行动失败，并付出代价。' },
      { min: 6, max: 14, prompt: '玩家这次的行动勉强成功，但留下一个麻烦。' },
      { min: 15, max: null, prompt: '玩家这次的行动干净利落地成功。' },
    ],
  };
}
