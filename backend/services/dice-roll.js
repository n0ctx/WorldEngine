/**
 * 掷骰：代码决定点数，模型只负责写出后果。
 * 结果存的是当时的完整快照，之后改名、改提示词、删骰子都不影响已掷出的一轮。
 */

import crypto from 'node:crypto';
import { listDiceByWorldId } from '../db/queries/dice.js';
import { updateMessageDiceRolls } from '../db/queries/messages.js';
import { getMessageById } from './sessions.js';
import { getSessionPersonaStateValues } from '../db/queries/session-state-values.js';
import { MAX_FACES, MIN_FACES } from './dice-rules.js';
import { createLogger, formatMeta } from '../utils/logger.js';

const log = createLogger('dice', 'magenta');

function parseNumber(json) {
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

/** 返回 { faces, binding } 或 { skipped, binding } */
function resolveFaces(die, stateRows) {
  if (die.face_source === 'fixed') return { faces: die.faces, binding: null };
  if (!die.field_id) return { skipped: '绑定的状态已不存在', binding: null };
  if (die.field_type !== 'number') return { skipped: `「${die.field_label}」已不是数值状态`, binding: null };
  const value = parseNumber(stateRows().find((row) => row.field_key === die.field_key)?.effective_value_json);
  const binding = { label: die.field_label, value };
  if (value === null) return { skipped: `「${die.field_label}」还没有数值`, binding };
  const faces = Math.min(Math.floor(value), MAX_FACES);
  if (faces < MIN_FACES) return { skipped: `「${die.field_label}」是 ${value}，不足 ${MIN_FACES} 面`, binding };
  return { faces, binding };
}

export function rollDie(die, stateRows, randomInt = crypto.randomInt) {
  const base = { diceId: die.id, name: die.name, trigger: die.trigger_mode };
  const { faces = null, binding, skipped = null } = resolveFaces(die, stateRows);
  if (skipped) return { ...base, faces: null, value: null, band: null, prompt: '', binding, skipped };
  const value = randomInt(1, faces + 1);
  const hit = die.bands.find((band) => value >= band.min && (band.max === null || value <= band.max));
  return {
    ...base, faces, value, band: hit ? { min: hit.min, max: hit.max } : null, prompt: hit?.prompt ?? '', binding, skipped: null,
  };
}

function missingDie(id, prior, reason) {
  return {
    diceId: id, name: prior?.name ?? '骰子', trigger: 'manual', faces: null, value: null, band: null, prompt: '', binding: null, skipped: reason,
  };
}

function rollAll({ sessionId, worldId, manualIds, prior }) {
  const dice = worldId ? listDiceByWorldId(worldId) : [];
  const armed = new Set(manualIds);
  const known = new Map(dice.map((die) => [die.id, die]));
  let rows;
  const stateRows = () => (rows ??= getSessionPersonaStateValues(sessionId, worldId));
  const results = dice
    .filter((die) => die.enabled && (die.trigger_mode === 'auto' || armed.has(die.id)))
    .map((die) => rollDie(die, stateRows));
  for (const id of armed) {
    const die = known.get(id);
    if (die?.enabled) continue;
    const snapshot = die ?? prior.find((result) => result.diceId === id);
    results.push(missingDie(id, snapshot, die ? '骰子已停用' : '骰子已删除'));
  }
  return results;
}

/**
 * 决定一轮用哪份掷骰记录。
 *   fresh            新发送：自动骰子 + 点亮的手动骰子；
 *   reroll / stale   重掷：上次的手动骰子 + 现在启用的自动骰子；
 *   其余             沿用原记录，从没掷过也不补掷。
 *
 * @returns {{ record: object|null, rolled: boolean, changed: boolean }} changed：界面上的记录需要更新
 */
export function rollTurnDice({ sessionId, worldId, messageId = null, diceIds = [], fresh = false, reroll = false }) {
  const previous = messageId ? getMessageById(messageId)?.dice_rolls ?? null : null;
  if (!fresh && !reroll && previous?.status !== 'stale') return { record: previous, rolled: false, changed: false };

  const prior = previous?.results ?? [];
  const manualIds = fresh ? diceIds : prior.filter((result) => result.trigger === 'manual').map((result) => result.diceId);
  const results = rollAll({ sessionId, worldId, manualIds, prior });
  if (results.length > 0) {
    log.info(`ROLL  ${formatMeta({ session: sessionId.slice(0, 8), rolled: results.filter((r) => !r.skipped).length, skipped: results.filter((r) => r.skipped).length })}`);
  }
  const record = results.length > 0 ? { status: 'rolled', results } : null;
  return { record, rolled: true, changed: Boolean(record || previous) };
}

export function saveRoundDice(messageId, record) {
  updateMessageDiceRolls(messageId, record);
}

/** 玩家消息改过：保留上次掷了哪些骰子，下次生成时重掷。编辑与生成是两次请求，标记须落库。 */
export function markDiceStale(message) {
  updateMessageDiceRolls(message.id, { status: 'stale', results: message.dice_rolls?.results ?? [] });
}
