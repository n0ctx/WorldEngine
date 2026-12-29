import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createRouteTestContext } from '../helpers/http.js';
import { resetMockEnv } from '../helpers/test-env.js';
import { insertCharacter, insertMessage, insertSession, insertWorld } from '../helpers/fixtures.js';

const ctx = createRouteTestContext('regenerate-originals');
const { db } = ctx.sandbox;
after(() => ctx.close());

function setup(mode) {
  resetMockEnv();
  const world = insertWorld(db);
  const session = insertSession(db, mode === 'chat'
    ? { character_id: insertCharacter(db, world.id).id }
    : { world_id: world.id, mode });
  const user = insertMessage(db, session.id, { role: 'user', content: '提问', created_at: 1 });
  const answer = insertMessage(db, session.id, { role: 'assistant', content: '<think>私密<think>内层</think></think>  第一答\n', created_at: 1 });
  db.prepare('UPDATE messages SET next_options = ? WHERE id = ?').run('["选项"]', answer.id);
  insertMessage(db, session.id, { role: 'user', content: '不备份用户输入', created_at: 2 });
  insertMessage(db, session.id, { role: 'assistant', content: '第二答<think>未结束', created_at: 3 });
  const base = mode === 'chat' ? `/api/sessions/${session.id}` : `/api/worlds/${world.id}/writing-sessions/${session.id}`;
  const post = (path) => ctx.request(`${base}/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ afterMessageId: user.id }),
  });
  const recover = async () => (await (await ctx.request(`${base}/recover-stream`)).json()).task;
  const read = () => db.prepare('SELECT * FROM messages WHERE session_id=? ORDER BY created_at,rowid').all(session.id);
  const before = read();
  const unchanged = () => assert.deepEqual(read(), before);
  return { post, recover, session, user, unchanged };
}

const originals = [{ content: '  第一答\n', options: ['选项'] }, { content: '第二答', options: [] }];
function originalEvent(raw) {
  return raw.split('\n').filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6))).find((event) => event.type === 'regeneration_originals');
}

for (const mode of ['chat', 'writing']) {
  test(`${mode}: 首字前失败或再次失败后仍能取回原文，成功后清除`, async () => {
    const { post, recover, session, user, unchanged } = setup(mode);
    const other = setup(mode);
    process.env.MOCK_LLM_STREAM_ERROR = '模型不可用';
    for (let n = 0; n < 2; n++) {
      const raw = await (await post('regenerate')).text();
      assert.match(raw, /模型不可用/);
      assert.equal(originalEvent(raw), undefined);
      assert.doesNotMatch(raw, /私密|内层|未结束/);
      unchanged();
    }
    const store = await import('../../services/session-stream-task-store.js');
    store.__testables.tasks.clear();
    store.hydrateSessionStreamTasks();
    unchanged();
    assert.equal(await recover(), null);
    // 兼容 2.0 已截断的旧会话：仍然能读取原文，并随成功提交清理。
    db.prepare('INSERT INTO regeneration_originals VALUES (?,?,?)').run(session.id, user.id, JSON.stringify(originals));
    assert.equal(await other.recover(), null);
    if (mode === 'writing') {
      const chat = await ctx.request(`/api/sessions/${session.id}/recover-stream`);
      assert.equal((await chat.json()).task, null);
    }
    // 同一事务中插入替代消息后再回滚，备份也必须原封不动。
    db.exec('BEGIN');
    try {
      insertMessage(db, session.id, { role: 'assistant', content: '未提交' });
      assert.equal(db.prepare('SELECT 1 FROM regeneration_originals WHERE session_id=?').get(session.id), undefined);
    } finally {
      db.exec('ROLLBACK');
    }
    assert.deepEqual((await recover()).originals, originals);
    resetMockEnv();
    process.env.MOCK_LLM_STREAM_CHUNKS = '["新回答"]';
    assert.match(await (await post('regenerate')).text(), /新回答/);
    assert.equal(await recover(), null);
  });

  test(`${mode}: 思考或正文途中停止都保留完整原稿`, async () => {
    const { post, recover, unchanged } = setup(mode);
    for (const chunk of ['<think>未完成', '<think>完成</think>', '可见正文']) {
      process.env.MOCK_LLM_STREAM_CHUNKS = JSON.stringify([chunk, '尾声']);
      process.env.MOCK_LLM_STREAM_DELAYS = '[0,500]';
      const response = await post('regenerate');
      const reader = response.body.getReader();
      let raw = '';
      const decoder = new TextDecoder();
      while (!raw.includes(chunk)) {
        const { done, value } = await reader.read();
        assert.ok(!done);
        raw += decoder.decode(value, { stream: true });
      }
      await post('stop');
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        raw += decoder.decode(value, { stream: true });
      }
      assert.equal(originalEvent(raw), undefined);
      assert.equal(await recover(), null);
      unchanged();
    }
  });

  test(`${mode}: 旧版截断后的唯一备份在失败和停止后仍可恢复`, async () => {
    const { session, user, post, recover } = setup(mode);
    db.prepare('DELETE FROM messages WHERE session_id=? AND id<>?').run(session.id, user.id);
    db.prepare('INSERT INTO regeneration_originals VALUES (?,?,?)').run(session.id, user.id, JSON.stringify(originals));
    process.env.MOCK_LLM_STREAM_ERROR = '模型不可用';
    await (await post('regenerate')).text();
    assert.deepEqual((await recover()).originals, originals);
    resetMockEnv();
    for (const chunk of ['<think>推理', '未完成段落']) {
      process.env.MOCK_LLM_STREAM_CHUNKS = JSON.stringify([chunk, '结局']);
      process.env.MOCK_LLM_STREAM_DELAYS = '[0,700]';
      const res = await post('regenerate');
      const reader = res.body.getReader();
      let raw = '';
      while (!raw.includes(chunk)) {
        const next = await reader.read();
        assert.ok(!next.done);
        raw += new TextDecoder().decode(next.value);
      }
      await post('stop');
      while (!(await reader.read()).done) { /* 等流结束 */ }
      assert.deepEqual((await recover()).originals, originals);
    }
    process.env.MOCK_LLM_STREAM_CHUNKS = '["完成稿"]';
    assert.match(await (await post('regenerate')).text(), /完成稿/);
    assert.equal(await recover(), null);
  });

  test(`${mode}: 首字前停止可以取回原文，删除锚点后不可取回`, async () => {
    const { post, recover, user, session, unchanged } = setup(mode);
    process.env.MOCK_LLM_STREAM_CHUNKS = '["不应出现"]';
    process.env.MOCK_LLM_STREAM_DELAYS = '[300]';
    const response = await post('regenerate');
    if (mode === 'writing') {
      const base = `/api/sessions/${session.id}`;
      const stream = await ctx.request(`${base}/stream`);
      await stream.body.cancel();
      assert.equal(stream.status, 404);
      assert.equal((await (await ctx.request(`${base}/recover-stream`)).json()).task, null);
    }
    assert.equal((await post('regenerate')).status, 409);
    assert.equal((await (await post('stop')).json()).active, true);
    assert.equal(originalEvent(await response.text()), undefined);
    unchanged();
    assert.equal(await recover(), null);
    db.prepare('INSERT INTO regeneration_originals VALUES (?,?,?)').run(session.id, user.id, JSON.stringify(originals));
    assert.deepEqual((await recover()).originals, originals);
    db.prepare('DELETE FROM messages WHERE id=?').run(user.id);
    assert.equal(await recover(), null);
  });
}
