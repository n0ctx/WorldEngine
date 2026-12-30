// state 条目的触发条件：字段定位、运算符归一、取值校验。写错的条件不会报错，只会让条目永远不触发，所以在写入前拦下。

import { CONDITION_OPERATORS, buildWorldConditionContext, resolveConditionField } from '../proposal-entry-ops.js';
import { fail } from './common.js';
import { fieldRowsWithPending, pendingFieldOps } from './fields.js';

const CONDITION_EXAMPLE = '[{ field: "玩家.生命", op: "<", value: 30 }]';

// 单个条件对象当成只有一项的列表；每项必须是 { field, op, value }。
export function conditionList(value, name) {
  if (value == null) return [];
  const items = Array.isArray(value) ? value : [value];
  for (const c of items) {
    if (!c || typeof c !== 'object' || Array.isArray(c) || !c.field || !c.op || !('value' in c)) {
      fail(`${name} 每项需要 { field, op, value }，如 ${CONDITION_EXAMPLE}`);
    }
    if (!CONDITION_OPERATORS.includes(String(c.op).trim())) {
      fail(`条件运算符 "${c.op}" 不支持，可用：${CONDITION_OPERATORS.join(' ')}`);
    }
  }
  return items;
}

const conditionKey = (c) => JSON.stringify([c.field, c.op, String(c.value)]);
export const CONDITION_PATCH = {
  keyOf: conditionKey,
  // remove 可只写字段名，或写 { field, op?, value? } 进一步限定
  matches: (c, target) => (typeof target === 'string'
    ? c.field === target
    : c.field === target?.field
      && (target.op === undefined || c.op === target.op)
      && (target.value === undefined || String(c.value) === String(target.value))),
};

const TARGET_OF_SCOPE = { 世界: 'world', 玩家: 'persona', 角色: 'character' };
const EQUAL = ['=', '等于', 'eq'];
const NOT_EQUAL = ['!=', 'ne'];
const CONTAINS = ['包含', '不包含', 'contains', 'not_contains'];
const OVER_MAX = { '>': (v, max) => v >= max, gt: (v, max) => v >= max, '>=': (v, max) => v > max, gte: (v, max) => v > max };
const UNDER_MIN = { '<': (v, min) => v <= min, lt: (v, min) => v <= min, '<=': (v, min) => v < min, lte: (v, min) => v < min };

// 层名写错（如「玖家.生命」）但字段名在三层里唯一时，按字段名认。
function locate(name, context) {
  const hit = resolveConditionField(name, context);
  if (hit.field) return hit;
  const [scope, ...rest] = String(name).split('.');
  if (rest.length === 0 || scope in TARGET_OF_SCOPE) return hit;
  const matches = context.byLabel.get(rest.join('.').trim()) ?? [];
  return matches.length === 1 ? resolveConditionField(`${matches[0].scopeLabel}.${matches[0].label}`, context) : hit;
}

function checkNumber(cond, row, where) {
  const value = Number(cond.value);
  if (!Number.isFinite(value) || String(cond.value).trim() === '') fail(`${where} 是数值字段，value 需要数字，收到 ${JSON.stringify(cond.value)}`);
  const max = row.max_value ?? Infinity;
  const min = row.min_value ?? -Infinity;
  if (OVER_MAX[cond.op]?.(value, max) || UNDER_MIN[cond.op]?.(value, min)) {
    fail(`${where} ${cond.op} ${value} 永远不成立：字段范围是 ${row.min_value ?? '不限'} 到 ${row.max_value ?? '不限'}`);
  }
  return EQUAL.includes(cond.op) ? { ...cond, op: '=' } : cond;
}

// 枚举、布尔、文本按文字比较。「包含」只要有选项含这几个字就可能成立。
function checkWords(cond, row, where) {
  const value = String(cond.value).trim();
  const options = row.type === 'boolean' ? ['true', 'false'] : (row.type === 'enum' && row.enum_options) || [];
  const possible = CONTAINS.includes(cond.op) ? options.some((o) => o.includes(value)) : options.includes(value);
  if (options.length > 0 && !possible) fail(`${where} 没有取值 ${JSON.stringify(cond.value)}，可选：${options.join('、')}`);
  if (EQUAL.includes(cond.op)) return { ...cond, value, op: row.type === 'list' ? '包含' : '等于' };
  if (NOT_EQUAL.includes(cond.op)) return { ...cond, value, op: row.type === 'list' ? '不包含' : '!=' };
  return cond;
}

/** 返回归一后的条件；字段不存在、取值不可能成立时报错。kept 是条目原有的条件，这次没改到的照旧保留，不拿来拦住别的修改。 */
export function resolveConditions(worldId, conditions, ctx, kept = []) {
  if (!conditions?.length) return conditions;
  const context = buildWorldConditionContext(worldId, pendingFieldOps(worldId, ctx));
  const untouched = new Set(kept.map(conditionKey));
  return conditions.map((given) => {
    if (untouched.has(conditionKey(given))) return given;
    const cond = { ...given, op: String(given.op).trim() };
    const { field, targetField } = locate(cond.field, context);
    if (!field) {
      const available = [...context.byScopedLabel.keys()].join('、') || '（无）';
      return fail(`条件字段 "${cond.field}" 不存在。可用字段：${available}`);
    }
    const located = { ...cond, field: targetField };
    const row = fieldRowsWithPending(worldId, TARGET_OF_SCOPE[field.scopeLabel], ctx).find((f) => f.label === field.label);
    if (row?.type === 'number') return checkNumber(located, row, targetField);
    return ['enum', 'boolean', 'text', 'list'].includes(row?.type) ? checkWords(located, row, targetField) : located;
  });
}
