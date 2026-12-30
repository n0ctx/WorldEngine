import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRouteTestContext } from '../helpers/http.js';
import { insertWorld, insertCharacter, insertPersona, insertSession, insertMessage } from '../helpers/fixtures.js';

const ctx = createRouteTestContext('deletion-integrity');
const { db, uploadsDir, root } = ctx.sandbox;
const store = await import('../../services/session-stream-task-store.js');
after(() => ctx.close());
const remove = url => ctx.request(url, { method: 'DELETE' });
const post = (url, body = {}) => ctx.request(url, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

function seed(mode = 'chat', world = insertWorld(db)) {
  const owner = mode === 'chat' ? insertCharacter(db, world.id) : insertPersona(db, world.id);
  const { id } = insertSession(db, mode === 'chat' ? { character_id: owner.id } :
    { world_id: world.id, mode, persona_id: owner.id });
  const base = mode === 'chat' ? '/api/sessions/' + id : '/api/worlds/' + world.id + '/writing-sessions/' + id;
  const m = insertMessage(db, id, { content: '原稿', created_at: 1 });
  const file = 'attachments/' + m.id + '_0.png';
  const image = path.join(uploadsDir, file);
  const diary = path.join(root, 'daily', id, '2000-01-01.md');
  for (const target of [image, diary]) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, '原件');
  }
  db.prepare('UPDATE messages SET attachments=? WHERE id=?').run(JSON.stringify([file]), m.id);
  const recover = async () => (await (await ctx.request(base + '/recover-stream')).json()).task;
  const exists = () => db.prepare('SELECT content FROM messages WHERE id=?').pluck().get(m.id);
  return { id, owner, base, world, m, file, image, diary, recover, exists };
}

async function blocked(table, action) {
  db.exec("CREATE TRIGGER reject_delete BEFORE DELETE ON " + table + " BEGIN SELECT RAISE(ABORT,'blocked'); END");
  try { assert.ok((await action()).status >= 400); }
  finally { db.exec('DROP TRIGGER reject_delete'); }
}

test('玩家卡删除失败：保留当前选择、写作正文、版本和磁盘原件', async () => {
  const w = insertWorld(db);
  insertPersona(db, w.id, { created_at: 1 });
  const a = seed('writing', w);
  db.prepare('UPDATE worlds SET active_persona_id=? WHERE id=?').run(a.owner.id, w.id);
  assert.equal((await post(a.base + '/versions/fork', { messageId: a.m.id })).status, 200);
  await blocked('personas', () => remove('/api/personas/' + a.owner.id));
  assert.equal(a.exists(), '原稿');
  assert.equal((await (await ctx.request(a.base + '/versions')).json()).versions.length, 1);
  assert.equal(fs.readFileSync(a.image, 'utf8'), '原件');
  assert.equal(db.prepare('SELECT active_persona_id FROM worlds WHERE id=?').pluck().get(w.id), a.owner.id);
  const next = await (await post('/api/worlds/' + w.id + '/writing-sessions')).json();
  assert.equal(next.persona_id, a.owner.id);
});

test('数据库忽略删除时不丢失会话、文件、选中玩家卡或恢复任务，也不发出删除通知', async () => {
  const w = insertWorld(db);
  insertPersona(db, w.id);
  const a = seed('writing', w);
  db.prepare('UPDATE worlds SET active_persona_id=? WHERE id=?').run(a.owner.id, w.id);
  const { registerOnDelete } = await import('../../utils/cleanup-hooks.js');
  const fired = [];
  registerOnDelete('message', id => { if (id === a.m.id) fired.push(id); });
  registerOnDelete('session', id => { if (id === a.id) fired.push(id); });
  store.createSessionStreamTask({ sessionId: a.id, mode: 'writing', messages: [a.m] });
  const url = '/api/personas/' + a.owner.id;
  db.exec('CREATE TRIGGER suppress BEFORE DELETE ON personas BEGIN SELECT RAISE(IGNORE); END');
  try { assert.equal((await remove(url)).ok, false); }
  finally { db.exec('DROP TRIGGER suppress'); }
  assert.deepEqual(fired, []);
  assert.ok(store.getSessionStreamTaskSnapshot(a.id));
  assert.equal(a.exists(), '原稿');
  assert.ok(fs.existsSync(a.image));
  assert.equal(db.prepare('SELECT active_persona_id FROM worlds WHERE id=?').pluck().get(w.id), a.owner.id);
  assert.ok((await remove(url)).ok);
  assert.deepEqual(fired, [a.m.id, a.id]);
});

test('同时删除最后两张玩家卡：被拒绝的一方保留会话、正文和附件', async () => {
  const w = insertWorld(db);
  const pair = [seed('writing', w), seed('writing', w)];
  const { deletePersonaService } = await import('../../services/personas.js');
  const results = await Promise.allSettled(pair.map(a => deletePersonaService(a.owner.id)));
  const survivor = pair[results.findIndex(r => r.status === 'rejected')];
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(survivor.exists(), '原稿');
  assert.equal(fs.readFileSync(survivor.image, 'utf8'), '原件');
});

test('删除请求进入清理阶段后新建的写作会话不会被级联删除', async () => {
  const world = insertWorld(db);
  const fallback = insertPersona(db, world.id);
  const a = seed('writing', world);
  db.prepare('UPDATE worlds SET active_persona_id=? WHERE id=?').run(a.owner.id, world.id);
  const { deletePersonaService } = await import('../../services/personas.js');
  const { createWritingSession } = await import('../../services/writing-sessions.js');
  const pending = deletePersonaService(a.owner.id);
  const next = createWritingSession(world.id);
  const draft = insertMessage(db, next.id, { content: '新稿' });
  await pending;
  assert.equal(next.persona_id, fallback.id);
  assert.equal(db.prepare('SELECT content FROM messages WHERE id=?').pluck().get(draft.id), '新稿');
  assert.ok((await (await ctx.request('/api/worlds/' + world.id + '/writing-sessions')).json())
    .some(s => s.id === next.id));
});

for (const kind of ['message', 'chat', 'writing', 'character', 'world']) {
  test(kind + ' 删除中止保留原件，提交后清理文件和恢复任务', async () => {
    const mode = kind === 'writing' ? 'writing' : 'chat';
    const a = seed(mode);
    const url = { message: a.base + '/messages/' + a.m.id, character: '/api/characters/' + a.owner.id,
      world: '/api/worlds/' + a.world.id }[kind] ?? a.base;
    store.createSessionStreamTask({ sessionId: a.id, mode, messages: [a.m] });
    store.hydrateSessionStreamTasks();
    await blocked(kind === 'message' ? 'messages' : 'sessions', () => remove(url));
    assert.equal(a.exists(), '原稿');
    assert.equal(fs.readFileSync(a.image, 'utf8'), '原件');
    assert.equal(fs.readFileSync(a.diary, 'utf8'), '原件');
    assert.ok(await a.recover());
    assert.ok((await remove(url)).ok);
    assert.equal(a.exists(), undefined);
    assert.equal(fs.existsSync(a.image), false);
    if (kind !== 'message') assert.equal(fs.existsSync(a.diary), false);
    assert.equal(store.getSessionStreamTaskSnapshot(a.id), null);
    store.hydrateSessionStreamTasks();
    if (mode === 'chat') assert.equal(await a.recover(), null);
    assert.equal(db.prepare('SELECT id FROM session_stream_tasks WHERE session_id=?').get(a.id), undefined);
  });
}

test('会话删除被拒时保留流连接，提交后立即中止生成并关闭 SSE', async () => {
  const a = seed();
  const task = store.createSessionStreamTask({ sessionId: a.id, mode: 'chat', messages: [a.m] });
  const controller = new AbortController();
  const { activeStreams } = await import('../../services/chat.js');
  activeStreams.set(a.id, controller);
  let ends = 0;
  store.attachSessionStreamSse(a.id, task.id, { set() {}, on() {}, end() { ends++; } });
  await blocked('sessions', () => remove(a.base));
  assert.equal(controller.signal.aborted, false);
  assert.equal(ends, 0);
  assert.equal(store.getSessionStreamTaskSnapshot(a.id).id, task.id);
  assert.ok((await remove(a.base)).ok);
  assert.equal(controller.signal.aborted, true);
  assert.equal(ends, 1);
  assert.equal(activeStreams.has(a.id), false);
  store.emitSessionStreamEvent(a.id, { delta: '迟到的内容' }, { taskId: task.id });
  assert.equal(store.getSessionStreamTaskSnapshot(a.id), null);
});

for (const archived of [false, true]) {
  test('删除会话后保留其它故事引用的附件，历史引用=' + archived, async () => {
    const a = seed(), b = seed();
    insertMessage(db, b.id, { role: 'assistant', content: '共用', attachments: [a.file], created_at: 2 });
    if (archived) assert.ok((await post(b.base + '/versions/fork', { messageId: b.m.id })).ok);
    assert.ok((await remove(a.base)).ok);
    if (archived) {
      const [v] = (await (await ctx.request(b.base + '/versions')).json()).versions;
      assert.ok((await post(b.base + '/versions/switch', { versionId: v.id })).ok);
    }
    assert.equal(fs.readFileSync(a.image, 'utf8'), '原件');
  });
}

test('清除全部日记：活动表拒绝删除时历史版本也回滚', async () => {
  const a = seed();
  insertMessage(db, a.id, { role: 'assistant', content: '正文', created_at: 2, id: 'diary-anchor' });
  db.prepare('INSERT INTO daily_entries (id,session_id,date_str,date_display,summary,triggered_by_round_index,created_at,body) VALUES (?,?,?,?,?,?,?,?)')
    .run(a.id, a.id, '2000-01-01', '日期', '摘要', 1, 42, '历史');
  assert.ok((await post(a.base + '/versions/fork', { messageId: 'diary-anchor' })).ok);
  db.prepare('UPDATE daily_entries SET body=? WHERE session_id=?').run('当前', a.id);
  const read = () => db.prepare('SELECT body FROM daily_entries WHERE session_id=?').pluck().get(a.id);
  await blocked('daily_entries', () => post('/api/worlds/clear-all-diaries'));
  assert.equal(read(), '当前');
  const [v] = (await (await ctx.request(a.base + '/versions')).json()).versions;
  assert.ok((await post(a.base + '/versions/switch', { versionId: v.id })).ok);
  assert.equal(read(), '历史');
});
