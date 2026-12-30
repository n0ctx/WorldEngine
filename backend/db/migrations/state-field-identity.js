// 活动表仍用可读的 field_key，便于旧客户端继续读写。字段变更与所有关联值的
// 移动/清理在同一条 SQLite 语句中完成，覆盖导入、服务和直接查询三条路径。
function bindScope(db, scope, owners) {
  const fields = `${scope}_state_fields`;
  const clear = (key, tables = owners) => tables.map(([table, owner]) =>
    `DELETE FROM ${table} WHERE field_key = ${key}.field_key AND ${owner.replaceAll('$world', `${key}.world_id`)};`).join('\n');
  const move = owners.map(([table, owner]) =>
    `UPDATE ${table} SET field_key = NEW.field_key WHERE field_key = OLD.field_key AND ${owner.replaceAll('$world', 'OLD.world_id')};`).join('\n');
  db.exec(`
    INSERT OR IGNORE INTO legacy_state_field_ids (world_id, scope, field_key, field_id)
      SELECT world_id, '${scope}', field_key, id FROM ${fields};
    CREATE TRIGGER IF NOT EXISTS ${fields}_delete_values AFTER DELETE ON ${fields} BEGIN
      ${clear('OLD')}
    END;
    CREATE TRIGGER IF NOT EXISTS ${fields}_new_key AFTER INSERT ON ${fields} BEGIN
      -- 全局值可在字段首次创建前预置；会话孤值不属于新字段。
      ${clear('NEW', owners.filter(([table]) => table.startsWith('session_')))}
    END;
    CREATE TRIGGER IF NOT EXISTS ${fields}_rename_values AFTER UPDATE OF field_key ON ${fields}
      WHEN OLD.field_key <> NEW.field_key BEGIN
      ${clear('NEW')}
      ${move}
    END;
  `);
}

export function migrateStateFieldIdentity(db) {
  db.transaction(() => {
    // 只冻结升级时的键 → ID，旧版压缩包、轮次和基线无需重写或解压。
    db.exec(`CREATE TABLE IF NOT EXISTS legacy_state_field_ids (
      world_id TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
      scope TEXT NOT NULL, field_key TEXT NOT NULL, field_id TEXT NOT NULL,
      PRIMARY KEY (world_id, scope, field_key)
    );
    CREATE INDEX IF NOT EXISTS idx_session_world_field ON session_world_state_values(world_id, field_key);
    CREATE INDEX IF NOT EXISTS idx_session_persona_field ON session_persona_state_values(world_id, field_key);
    CREATE INDEX IF NOT EXISTS idx_session_character_field ON session_character_state_values(character_id, field_key);
    CREATE INDEX IF NOT EXISTS idx_session_entity_field ON session_entity_state_values(field_key, session_id);
    `);
    for (const scope of ['world', 'persona']) {
      bindScope(db, scope, [
        [`${scope}_state_values`, 'world_id = $world'],
        [`session_${scope}_state_values`, 'world_id = $world'],
      ]);
    }
    const character = 'character_id IN (SELECT id FROM characters WHERE world_id = $world)';
    bindScope(db, 'character', [
      ['character_state_values', character],
      ['session_character_state_values', character],
      ['session_entity_state_values', `session_id IN (SELECT s.id FROM sessions s
        LEFT JOIN characters c ON c.id = s.character_id WHERE COALESCE(s.world_id, c.world_id) = $world)`],
    ]);
  })();
}
