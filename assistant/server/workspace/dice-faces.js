// 骰子面数的写法：整数、"d20"、"20面"，或 "玩家.<数值状态>"。

import { fail } from './common.js';
import { fieldRowsWithPending } from './fields.js';

// 模型常写出全角数字和符号
export const halfWidth = (value) => String(value ?? '').normalize('NFKC').trim();

function findPersonaField(worldId, name, ctx) {
  const rows = fieldRowsWithPending(worldId, 'persona', ctx);
  const field = rows.find((row) => row.field_key === name)
    ?? rows.find((row) => halfWidth(row.label) === name)
    ?? rows.find((row) => row.field_key === `${name}_user`);
  if (field?.type === 'number') return field;
  const available = rows.filter((row) => row.type === 'number').map((row) => `玩家.${row.label}`).join('、')
    || '（无，可在同一批里先建 persona 层的 number 字段）';
  return fail(`${field ? `玩家状态 "${name}" 不是数值类型` : `没有玩家状态 "${name}"`}，不能决定面数。可用：${available}`);
}

/** faces：整数（或数字文本）为固定面数，其余按玩家状态名处理。返回 { face_source, faces?, fieldKey? } */
export function resolveFaces(worldId, value, ctx) {
  const raw = halfWidth(value);
  if (!raw || typeof value === 'object') fail('faces 写整数面数，或写 "玩家.<数值状态>" 让面数跟随它');
  const notation = raw.match(/^(\d*)d(\d+)$/i);
  if (notation && Number(notation[1] || 1) !== 1) fail('一颗骰子只掷一次，不支持多颗相加；faces 只写面数，如 20');
  const fixed = Number(notation?.[2] ?? raw.replace(/\s*面$/, ''));
  if (Number.isFinite(fixed)) return { face_source: 'fixed', faces: fixed };
  const whole = fieldRowsWithPending(worldId, 'persona', ctx).find((row) => row.type === 'number' && halfWidth(row.label) === raw);
  if (whole) return { face_source: 'persona_state', fieldKey: whole.field_key };
  const scoped = raw.match(/^([^.]+)\.(.+)$/);
  if (scoped && ['世界', '角色', 'world', 'character'].includes(scoped[1])) fail('面数目前只能跟随玩家状态，写成 "玩家.<数值状态>"');
  return { face_source: 'persona_state', fieldKey: findPersonaField(worldId, scoped ? scoped[2].trim() : raw, ctx).field_key };
}
