// 骰子：每轮自动掷或由玩家点亮，掷中某一档就把该档的提示词交给剧情模型。
//
// 模型只写判断与创作的内容：面数写整数或「玩家.<数值状态>」，各档写成 { "1-5": 提示词, "16+": 提示词 }。
// 后端补齐：绑定字段的定位（含同一批里即将新建的字段）、区间校验、各档概率。

import { getDieById } from '../../../backend/db/queries/dice.js';
import { getPersonaStateValuesWithFields } from '../../../backend/db/queries/persona-state-values.js';
import { createDie, deleteDie, listDice, reorderDice, updateDie } from '../../../backend/services/dice.js';
import { normalizeDie } from '../../../backend/services/dice-rules.js';

import { claimName, compact, fail, parseFields, parseStoredValue, requireObjectKeys, requireText } from './common.js';
import { any, bool, intAtLeast, object, oneOf, text } from './coerce.js';
import { halfWidth, resolveFaces } from './dice-faces.js';
import { fieldRowsWithPending } from './fields.js';

const DICE_SPEC = {
  name: text,
  trigger: oneOf(['auto', 'manual']),
  faces: any,
  bands: object,
  enabled: bool,
  order: intAtLeast(1),
};
export const DICE_FIELDS = Object.keys(DICE_SPEC);

const POINTS_RE = /^(\d+)(?:\s*[-–—~]\s*(\d+)|\s*(\+|以上))?$/;
const pointsOf = ({ min, max }) => (max === null ? `${min}+` : (min === max ? `${min}` : `${min}-${max}`));

function parsePoints(key) {
  const match = halfWidth(key).match(POINTS_RE);
  if (!match) fail(`bands 的键写点数："1"、"2-5" 或 "16+"，收到 "${key}"`);
  const min = Number(match[1]);
  if (match[3]) return { min, max: null };
  return { min, max: match[2] === undefined ? min : Number(match[2]) };
}

export function loadDie(id) {
  const die = getDieById(id);
  if (!die) fail(`骰子 dice:${id} 不存在；read("dice") 查看当前世界的骰子`);
  return die;
}

export const bandsView = (bands) => Object.fromEntries(bands.map((band) => [pointsOf(band), band.prompt]));

function facesView(die) {
  if (die.face_source === 'fixed') return die.faces;
  if (die.field_id && die.field_type !== 'number') return `（玩家.${die.field_label} 已不是数值，这颗骰子不会掷，请重写 faces）`;
  return die.field_id ? `玩家.${die.field_label}` : '（绑定的玩家状态已删除，这颗骰子不会掷，请重写 faces）';
}

// 当前激活玩家卡的初始值换成面数；取不到就不算概率
function initialFaces(die) {
  if (die.face_source === 'fixed') return die.faces;
  if (die.field_type !== 'number') return null;
  const row = getPersonaStateValuesWithFields(die.world_id).find((item) => item.field_key === die.field_key);
  const value = Math.floor(Number(parseStoredValue('number', row?.default_value_json)));
  return value >= 2 ? value : null;
}

/** 如 { "1-5": "25%", "未命中": "50%" }；让模型按概率调整区间，不用自己算 */
function oddsView(bands, faces) {
  const percent = (points) => `${Number(((points / faces) * 100).toFixed(1))}%`;
  const odds = {};
  let covered = 0;
  for (const band of bands) {
    const points = Math.max(0, Math.min(band.max ?? faces, faces) - band.min + 1);
    covered += points;
    odds[pointsOf(band)] = percent(points);
  }
  if (covered < faces) odds['未命中'] = percent(faces - covered);
  return odds;
}

/** 按初始值掷不到的档，以及占了一大半的第一档；供机制检查提醒 */
export function oddsWarnings(die) {
  const faces = initialFaces(die);
  if (!faces || die.trigger_mode !== 'manual') return [];
  const odds = oddsView(die.bands, faces);
  const unreachable = die.bands.map(pointsOf).filter((points) => odds[points] === '0%');
  const first = pointsOf(die.bands[0]);
  const last = pointsOf(die.bands.at(-1));
  return [
    unreachable.length > 0 && `骰子「${die.name}」按初始值只有 ${faces} 面，掷不到 ${unreachable.join('、')}`,
    die.bands.length > 1 && parseFloat(odds[first]) > 60 && `骰子「${die.name}」的 ${first} 占 ${odds[first]}，若是失败档，玩家会不敢掷`,
    die.bands.length > 1 && !unreachable.includes(last) && parseFloat(odds[last]) < 10 && `骰子「${die.name}」最好的 ${last} 只占 ${odds[last]}，几乎掷不到`,
  ].filter(Boolean).map((text) => `${text} → 用 update 改 bands 的分界（旧档写 null），或提高玩家卡的初始值`);
}

export function viewDie(die) {
  const faces = initialFaces(die);
  return compact({
    ref: `dice:${die.id}`,
    name: die.name,
    trigger: die.trigger_mode,
    faces: facesView(die),
    initial_faces: die.face_source === 'fixed' ? undefined : faces,
    enabled: die.enabled ? undefined : false,
    order: listDice(die.world_id).findIndex((item) => item.id === die.id) + 1,
    odds: faces ? oddsView(die.bands, faces) : undefined,
    bands: bandsView(die.bands),
  });
}

/** 骰子目录，按生效顺序排列 */
export function listDiceRows(worldId) {
  return listDice(worldId).map((die) => compact({
    ref: `dice:${die.id}`, name: die.name, trigger: die.trigger_mode, faces: facesView(die), enabled: die.enabled ? undefined : false,
  }));
}

// 按点数逐档合并：写了的档新增或改写，null 删掉该档，没写的保持不变
function mergeBands(current, changes) {
  if (!changes || Object.keys(changes).length === 0) fail('bands 没有要改的档；删掉某一档写 { "1-5": null }');
  const merged = new Map(current.map((band) => [pointsOf(band), band]));
  for (const [key, prompt] of Object.entries(changes)) {
    const points = parsePoints(key);
    const id = pointsOf(points);
    if (prompt !== null) merged.set(id, { ...points, prompt: text(prompt, `bands["${key}"]`) });
    else if (!merged.delete(id)) fail(`没有 ${id} 这一档可删；现有：${[...merged.keys()].join('、') || '（无）'}`);
  }
  return [...merged.values()];
}

function checkDie(die, storedBands = []) {
  try {
    return normalizeDie(die);
  } catch (err) {
    if (!/重叠/.test(err.message) || storedBands.length === 0) throw err;
    return fail(`${err.message}。已有的各档：${storedBands.map(pointsOf).join('、')}；要换掉旧档，把它写成 null`);
  }
}

// 绑定的字段可能是同一批里刚建的，落库时才有 id
const fieldIdOf = (worldId, key) => fieldRowsWithPending(worldId, 'persona').find((row) => row.field_key === key)?.id;

function toPatch(worldId, input, currentBands, ctx) {
  const { fieldKey, ...faces } = 'faces' in input ? resolveFaces(worldId, input.faces, ctx) : {};
  const patch = {
    ...('name' in input && { name: requireText(input.name, 'name（骰子名）') }),
    ...('trigger' in input && { trigger_mode: input.trigger }),
    ...('enabled' in input && { enabled: input.enabled }),
    ...('bands' in input && { bands: mergeBands(currentBands, input.bands) }),
    ...faces,
  };
  return { patch, bind: () => (fieldKey ? { ...patch, field_id: fieldIdOf(worldId, fieldKey) } : patch) };
}

function placeDie(worldId, id, order) {
  if (order === undefined) return;
  const ids = listDice(worldId).map((die) => die.id).filter((dieId) => dieId !== id);
  ids.splice(Math.min(order - 1, ids.length), 0, id);
  reorderDice(worldId, ids);
}

function oddsNote(die) {
  const faces = initialFaces(die);
  if (!faces) return die.field_type === 'number' ? '初始值不足 2，状态变成 2 以上才会掷' : '面数绑定已失效，请重写 faces';
  const chances = oddsView(die.bands, faces);
  const odds = [...die.bands.map(pointsOf), '未命中'].filter((points) => chances[points]).map((points) => `${points} ${chances[points]}`).join('，');
  return `${die.face_source === 'fixed' ? '' : '按初始值 '}${faces} 面：${odds}`;
}

export function planCreateDie(worldId, data, ctx) {
  const input = parseFields(data, DICE_SPEC, 'dice');
  requireText(input.name, 'name（骰子名）');
  claimName(ctx, 'dice', input.name, listDice(worldId).map((die) => [die.name, die.id]));
  if (!('faces' in input)) fail('dice 需要 faces：整数面数，或 "玩家.<数值状态>"');
  if (!input.bands || Object.keys(input.bands).length === 0) fail('dice 需要 bands，如 { "1-5": "失败的后果", "16+": "成功的结果" }');
  const { patch, bind } = toPatch(worldId, input, [], ctx);
  checkDie(patch);
  return async () => {
    const { id } = createDie(worldId, bind());
    placeDie(worldId, id, input.order);
    return `已创建 dice:${id}（${input.name}，${oddsNote(loadDie(id))}）`;
  };
}

export function planUpdateDie(id, data, ctx) {
  const current = loadDie(id);
  if (ctx.claimed.has(`dice:${id}`)) fail(`同一批里 dice:${id} 出现了两次；合并成一项再提交`);
  ctx.claimed.add(`dice:${id}`);
  const input = parseFields(data, DICE_SPEC, 'dice');
  requireObjectKeys(input, 'dice 没有要修改的字段');
  const { patch, bind } = toPatch(current.world_id, input, current.bands, ctx);
  checkDie({ ...current, ...patch }, current.bands);
  return async () => {
    updateDie(id, bind());
    placeDie(current.world_id, id, input.order);
    return `已更新 dice:${id}（${oddsNote(loadDie(id))}）`;
  };
}

export function planRemoveDie(id) {
  const die = loadDie(id);
  return async () => {
    deleteDie(id);
    return `已删除 dice:${id}（${die.name}）`;
  };
}
