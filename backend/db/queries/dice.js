import crypto from 'node:crypto';
import db from '../index.js';

const SELECT_DICE = `
  SELECT d.*, f.field_key, f.label AS field_label, f.type AS field_type
  FROM world_dice d LEFT JOIN persona_state_fields f ON f.id = d.field_id
`;
const COLUMNS = ['name', 'enabled', 'trigger_mode', 'face_source', 'faces', 'field_id'];

function parseDie(row) {
  if (!row) return undefined;
  const { bands_json: bandsJson, ...die } = row;
  return { ...die, bands: JSON.parse(bandsJson) };
}

export function getDieById(id) {
  return parseDie(db.prepare(`${SELECT_DICE} WHERE d.id = ?`).get(id));
}

export function listDiceByWorldId(worldId) {
  return db.prepare(`${SELECT_DICE} WHERE d.world_id = ? ORDER BY d.sort_order ASC, d.created_at ASC, d.rowid ASC`)
    .all(worldId).map(parseDie);
}

export function insertDie(worldId, die) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(`
    INSERT INTO world_dice (id, world_id, ${COLUMNS.join(', ')}, bands_json, sort_order, created_at, updated_at)
    VALUES (?, ?, ${COLUMNS.map(() => '?').join(', ')}, ?,
      (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM world_dice WHERE world_id = ?), ?, ?)
  `).run(id, worldId, ...COLUMNS.map((column) => die[column]), JSON.stringify(die.bands), worldId, now, now);
  return getDieById(id);
}

export function updateDieRow(id, die) {
  db.prepare(`UPDATE world_dice SET ${COLUMNS.map((column) => `${column} = ?`).join(', ')}, bands_json = ?, updated_at = ? WHERE id = ?`)
    .run(...COLUMNS.map((column) => die[column]), JSON.stringify(die.bands), Date.now(), id);
  return getDieById(id);
}

export function deleteDieRow(id) {
  return db.prepare('DELETE FROM world_dice WHERE id = ?').run(id);
}

export function reorderDiceRows(worldId, orderedIds) {
  const update = db.prepare('UPDATE world_dice SET sort_order = ? WHERE id = ? AND world_id = ?');
  db.transaction(() => {
    orderedIds.forEach((id, index) => update.run(index, id, worldId));
  })();
}
