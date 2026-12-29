import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test, { after } from 'node:test';
import { gzipSync, gunzipSync } from 'node:zlib';
import { initSchema } from '../../../db/schema.js';
import { createTestSandbox } from '../../helpers/test-env.js';
import {
  insertCharacter, insertMessage, insertSession, insertSessionCharacterStateValue, insertTurnRecord, insertWorld,
} from '../../helpers/fixtures.js';

const sandbox = createTestSandbox('story-versions');
sandbox.setEnv();
const { db } = sandbox;
const versionsUrl = new URL('../../../db/queries/story-versions.js', import.meta.url);
const {
  STORY_TABLES, saveVersion, listVersions, restoreVersion, publishVersion, listPendingVersions,
  discardVersion, versionAttachments, listVersionAttachmentReferences, purgeVersionDiaries,
} = await import('../../../db/queries/story-versions.js');
after(() => sandbox.cleanup());

test('旧库重启后可接续待发布版本；同毫秒按插入顺序排列，附件随版本和会话删除', (t) => {
  db.exec('ALTER TABLE sessions DROP COLUMN story_label; ALTER TABLE daily_entries DROP COLUMN body');
  const { id } = insertSession(db);
  initSchema(db);
  const message = insertMessage(db, id, { content: '第一句', attachments: ['a', 'b'] });
  t.mock.method(Date, 'now', () => 1234);
  const first = saveVersion(id, '起点');
  const next = saveVersion(id, '待发布', { pending: true });
  assert.deepEqual(listVersions(id), [{ id: first, label: '起点', messageCount: 1, preview: '第一句', createdAt: 1234 }]);
  const pending = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { listPendingVersions } from '${versionsUrl.href}';
    console.log(JSON.stringify(listPendingVersions()));
  `]);
  assert.deepEqual(JSON.parse(pending), [{ sessionId: id, versionId: next }]);
  assert.deepEqual(versionAttachments(id), ['["a","b"]', '["a","b"]']);
  publishVersion(id, next);
  assert.deepEqual(listPendingVersions(), []);
  assert.deepEqual(listVersions(id).map(v => v.id), [next, first]);
  discardVersion(id, first);
  assert.deepEqual(listVersionAttachmentReferences(), ['a', 'b'].map(file => ({ sessionId: id, id: message.id, file })));
  db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  assert.deepEqual(listVersions(id), []);
  assert.deepEqual(listVersionAttachmentReferences(), []);
  assert.equal(db.prepare('SELECT count(*) FROM story_version_attachments').pluck().get(), 0);
});

test('往返切换保留消息顺序、原回复、记忆、日记及章节，不覆盖运行任务', () => {
  const { id } = insertSession(db, { title: '原题' });
  const anchor = insertMessage(db, id, { created_at: 42, content: '问' });
  insertMessage(db, id, { created_at: 42, content: '答', role: 'assistant' });
  insertTurnRecord(db, id, { user_message_id: anchor.id });
  db.prepare('INSERT INTO regeneration_originals VALUES (?, ?, ?)').run(id, anchor.id, '["旧回复"]');
  db.prepare(`INSERT INTO daily_entries (id, session_id, date_str, date_display, summary, created_at, body)
    VALUES ('d', ?, '1000-01-01', '初一', '摘要', 1, '日记正文')`).run(id);
  db.prepare(`INSERT INTO chapter_titles VALUES ('c', ?, 1, '序章', 0, 1, 1)`).run(id);
  db.prepare(`INSERT INTO state_dynamic VALUES ('row', ?, 'e1', '地点', '港口', 1, NULL)`).run(id);
  const tables = ['messages', 'turn_records', 'regeneration_originals', 'daily_entries', 'chapter_titles', 'state_dynamic'];
  for (const table of tables) assert.ok(STORY_TABLES.includes(table), table);
  const read = () => tables.map(table => db.prepare(`SELECT * FROM ${table} WHERE session_id = ? ORDER BY rowid`).all(id));
  const before = read();
  const target = saveVersion(id, '港口');
  assert.equal(listVersions(id)[0].preview, '答');
  for (const table of tables) db.prepare(`DELETE FROM ${table} WHERE session_id = ?`).run(id);
  db.prepare(`UPDATE sessions SET title = '新题' WHERE id = ?`).run(id);
  db.prepare(`INSERT INTO session_stream_tasks (id, session_id, mode, status, messages_json, options_json, activated_entries_json, created_at, updated_at)
    VALUES ('task', ?, 'chat', 'done', '[]', '[]', '[]', 1, 1)`).run(id);
  const other = saveVersion(id, '空白');
  restoreVersion(id, target);
  assert.deepEqual(read(), before);
  assert.deepEqual(db.prepare('SELECT title, story_label FROM sessions WHERE id = ?').get(id), { title: '原题', story_label: '港口' });
  assert.equal(db.prepare('SELECT id FROM session_stream_tasks WHERE session_id = ?').pluck().get(id), 'task');
  assert.deepEqual(listVersions(id).map(v => v.id), [other]);
  restoreVersion(id, other);
  assert.deepEqual(read(), tables.map(() => []));
});

test('跨会话、损坏、主键冲突都不消耗目标或改变当前故事', () => {
  const { id } = insertSession(db);
  const other = insertSession(db).id;
  const old = insertMessage(db, id, { content: '旧' });
  const target = saveVersion(id, '版本');
  db.prepare('UPDATE messages SET session_id = ? WHERE id = ?').run(other, old.id);
  const current = insertMessage(db, id, { content: '新' });
  assert.throws(() => restoreVersion(other, target), { code: 'STORY_VERSION_NOT_FOUND' });
  assert.throws(() => restoreVersion(id, target), /UNIQUE/);
  const raw = db.prepare('SELECT snapshot FROM story_versions WHERE id = ?').pluck().get(target);
  const data = JSON.parse(gunzipSync(raw));
  data.tables.messages[0].session_id = other;
  for (const invalid of [Buffer.from('坏数据'), gzipSync(JSON.stringify(data))]) {
    db.prepare('UPDATE story_versions SET snapshot = ? WHERE id = ?').run(invalid, target);
    assert.throws(() => restoreVersion(id, target), { code: 'STORY_VERSION_INVALID' });
  }
  const messageId = db.prepare('SELECT id FROM messages WHERE session_id = ?').pluck();
  assert.equal(messageId.get(id), current.id);
  assert.equal(messageId.get(other), old.id);
  assert.equal(listVersions(id)[0].id, target);
  discardVersion(id, target);
});

test('搁置期间清空日记、删除角色卡：已发布和待发布版本均不复活已删除内容', () => {
  const world = insertWorld(db);
  const character = insertCharacter(db, world.id);
  const { id } = insertSession(db, { mode: 'writing', world_id: world.id });
  insertSessionCharacterStateValue(db, id, character.id);
  db.prepare(`INSERT INTO state_entities (row_id, entity_id, session_id, seq, type, name, card_id, valid_from_round)
    VALUES ('r', 'e', ?, 1, 'character', '小明', ?, 1)`).run(id, character.id);
  db.prepare(`INSERT INTO daily_entries (id, session_id, date_str, date_display, summary, created_at, body)
    VALUES ('old', ?, '1000-01-02', '初二', '摘要', 1, '日记正文')`).run(id);
  const versions = [saveVersion(id, '甲'), saveVersion(id, '乙', { pending: true })];
  db.prepare('DELETE FROM characters WHERE id = ?').run(character.id);
  purgeVersionDiaries();
  for (const version of versions) {
    restoreVersion(id, version);
    assert.deepEqual(db.prepare('SELECT name, card_id FROM state_entities WHERE session_id = ?').get(id), { name: '小明', card_id: null });
    assert.deepEqual(db.prepare('SELECT * FROM session_character_state_values WHERE session_id = ?').all(id), []);
    assert.deepEqual(db.prepare('SELECT * FROM daily_entries WHERE session_id = ?').all(id), []);
  }
});
