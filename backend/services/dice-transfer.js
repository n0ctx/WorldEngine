import crypto from 'node:crypto';
import { insertDiceRows, listDiceForExport } from '../db/queries/import-export.js';
import { getPersonaStateFieldsByWorldId } from '../db/queries/persona-state-fields.js';
import { normalizeDie } from './dice-rules.js';

/** 世界卡里的骰子：绑定的状态写成 field_key，换到别的库也能找回 */
export function exportDice(worldId) {
  return listDiceForExport(worldId).map(({ bands_json: bandsJson, ...die }) => ({ ...die, bands: JSON.parse(bandsJson) }));
}

/** 须在玩家状态字段写入之后调用；找不到绑定的字段时保留骰子，绑定记为失效。旧卡没有 dice。 */
export function importDice(worldId, dice = [], now) {
  const fieldIds = new Map(getPersonaStateFieldsByWorldId(worldId).map((field) => [field.field_key, field.id]));
  insertDiceRows(dice.map((die, index) => {
    const { bands, ...columns } = normalizeDie(die);
    return {
      ...columns,
      id: crypto.randomUUID(),
      world_id: worldId,
      field_id: columns.face_source === 'persona_state' ? fieldIds.get(die.field_key) ?? null : null,
      bands_json: JSON.stringify(bands),
      sort_order: die.sort_order ?? index,
      created_at: now,
      updated_at: now,
    };
  }));
}
