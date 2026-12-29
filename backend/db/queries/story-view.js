import Database from 'better-sqlite3';
import db, { withStoryView } from '../index.js';
import { STORY_TABLES } from './story-versions.js';

// 仅复制当前会话，不复制整个库和归档。主库只读；临时表可回滚、写召回索引和统计。
// 原表建表语句保留唯一键（UPSERT 所需），外键不跨 TEMP / main 数据库。
function shadow(view, table, sessionId) {
  const field = table === 'sessions' ? 'id' : 'session_id';
  const select = `SELECT * FROM main.${table} WHERE ${field}=? ORDER BY rowid`;
  if (table === 'context_state' || table.startsWith('session_')) {
    const { sql } = view.prepare("SELECT sql FROM main.sqlite_schema WHERE type='table' AND name=?").get(table);
    view.exec(sql.replace(/^CREATE TABLE/i, 'CREATE TEMP TABLE'));
    view.prepare(`INSERT INTO temp.${table} ${select}`).run(sessionId);
  } else {
    view.prepare(`CREATE TEMP TABLE ${table} AS ${select}`).run(sessionId);
  }
}

export async function inStoryView(sessionId, work) {
  const view = new Database(db.name, { readonly: true });
  try {
    view.pragma('foreign_keys = OFF');
    view.pragma('temp_store = MEMORY');
    view.transaction(() => {
      for (const table of ['sessions', ...STORY_TABLES]) shadow(view, table, sessionId);
      // 老库可能还没有默认玩家卡；装配时的惰性创建也不能影响原世界。
      view.exec(`CREATE TEMP TABLE worlds AS SELECT * FROM main.worlds WHERE id IN (
        SELECT COALESCE(s.world_id,c.world_id) FROM temp.sessions s LEFT JOIN main.characters c ON s.character_id=c.id
      );
      CREATE TEMP TABLE personas AS SELECT * FROM main.personas WHERE world_id IN (SELECT id FROM temp.worlds);`);
    })();
    return await withStoryView(view, work);
  } finally {
    view.close();
  }
}
