import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { initSchema } from '../../db/schema.js';

test('v10 正则规则升级后仍按旧行的先后打破平局', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE regex_rules (
      id TEXT PRIMARY KEY, scope TEXT, world_id TEXT, sort_order INTEGER, created_at INTEGER
    );
    INSERT INTO regex_rules VALUES ('b', 'ai_output', NULL, 0, 1), ('a', 'ai_output', NULL, 0, 1);
    PRAGMA user_version = 10;`);
    initSchema(db);
    assert.deepEqual(db.prepare('SELECT id, COALESCE(sort_tie, rowid) AS tie FROM regex_rules ORDER BY tie').all(), [
      { id: 'b', tie: 1 }, { id: 'a', tie: 2 },
    ]);
  } finally {
    db.close();
  }
});
