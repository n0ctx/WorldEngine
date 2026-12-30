import { deleteDieRow, getDieById, insertDie, listDiceByWorldId, reorderDiceRows, updateDieRow } from '../db/queries/dice.js';
import { getPersonaStateFieldById } from '../db/queries/persona-state-fields.js';
import { normalizeDie } from './dice-rules.js';
import { createLogger, formatMeta } from '../utils/logger.js';

const log = createLogger('svc', 'green');

export const DIE_NOT_FOUND = '骰子不存在';

function assertBindable(worldId, fieldId) {
  const field = typeof fieldId === 'string' ? getPersonaStateFieldById(fieldId) : null;
  if (field?.world_id !== worldId || field.type !== 'number') throw new Error('请选择这个世界里的一个数值类玩家状态');
}

export function listDice(worldId) {
  return listDiceByWorldId(worldId);
}

export function createDie(worldId, input) {
  const die = normalizeDie(input);
  const bound = die.face_source === 'persona_state';
  if (bound) assertBindable(worldId, input.field_id);
  const created = insertDie(worldId, { ...die, field_id: bound ? input.field_id : null });
  log.info(`dice.create  ${formatMeta({ id: created.id, worldId })}`);
  return created;
}

export function updateDie(id, patch) {
  const current = getDieById(id);
  if (!current) throw new Error(DIE_NOT_FOUND);
  const next = { ...current, ...patch };
  const die = normalizeDie(next);
  const bound = die.face_source === 'persona_state';
  // 绑定已失效的骰子仍可改名、停用；只有换绑定时才要求新字段有效
  const rebound = next.field_id !== current.field_id || current.face_source !== die.face_source;
  if (bound && rebound) assertBindable(current.world_id, next.field_id);
  const updated = updateDieRow(id, { ...die, field_id: bound ? next.field_id : null });
  log.info(`dice.update  ${formatMeta({ id, fields: Object.keys(patch) })}`);
  return updated;
}

export function deleteDie(id) {
  deleteDieRow(id);
  log.info(`dice.delete  ${formatMeta({ id })}`);
}

export function reorderDice(worldId, orderedIds) {
  reorderDiceRows(worldId, orderedIds);
}
