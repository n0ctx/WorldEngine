import db from '../index.js';

const scopes = ['world', 'persona', 'character'];
const definitions = scopes.map(scope =>
  `SELECT '${scope}' AS scope, field_key, id AS field_id FROM ${scope}_state_fields WHERE world_id = @worldId`).join(' UNION ALL ');

export function sessionFieldWorld(sessionId) {
  return db.prepare(`SELECT COALESCE(s.world_id, c.world_id) FROM sessions s
    LEFT JOIN characters c ON c.id = s.character_id WHERE s.id = ?`).pluck().get(sessionId);
}

function fieldRows(worldId) {
  return db.prepare(definitions).all({ worldId });
}

// 只存一份定义表，角色和 NPC 共用。值仍按原键保存，旧版可读。
export function captureFieldIds(worldId) {
  const fields = fieldRows(worldId);
  if (!fields.length) return undefined;
  return Object.fromEntries(scopes.map(scope => [scope, Object.fromEntries(fields
    .filter(row => row.scope === scope).map(row => [row.field_key, row.field_id]))]));
}

export function snapshotFieldResolver(worldId, fieldIds) {
  const active = fieldRows(worldId);
  const legacy = fieldIds ? [] : db.prepare('SELECT * FROM legacy_state_field_ids WHERE world_id = ?').all(worldId);
  const byScope = new Map();
  for (const scope of scopes) {
    const current = active.filter(row => row.scope === scope);
    const saved = fieldIds ? Object.entries(fieldIds[scope] ?? {}) : legacy
      .filter(row => row.scope === scope).map(row => [row.field_key, row.field_id]);
    byScope.set(scope, {
      ids: new Map(saved),
      keys: new Map(current.map(row => [row.field_id, row.field_key])),
      defined: new Set(current.map(row => row.field_key)),
    });
  }
  return (scope, fieldKey) => {
    const { ids, keys, defined } = byScope.get(scope);
    if (ids.has(fieldKey)) return keys.get(ids.get(fieldKey));
    // 无定义的旧自定义值仅在仍无对应定义时兼容；新建字段不能认领它。
    return defined.has(fieldKey) ? undefined : fieldKey;
  };
}
