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
  const answer = insertMessage(db, session.id, { role: 'assistant', content: '  第一答\n', created_at: 1 });
  db.prepare('UPDATE messages SET next_options = ? WHERE id = ?').run('["选项"]', answer.id);
  insertMessage(db, session.id, { role: 'user', content: '不备份用户输入', created_at: 2 });
  insertMessage(db, session.id, { role: 'assistant', content: '第二答', created_at: 3 });
  const base = mode === 'chat' ? `/api/sessions/${session.id}` : `/api/worlds/${world.id}/writing-sessions/${session.id}`;
  const post = (path) => ctx.request(`${base}/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ afterMessageId: user.id }),
  });
  const recover = async () => (await (await ctx.request(`${base}/recover-stream`)).json()).task;
  return { post, recover, session, user };
}

const originals = [{ content: '  第一答\n', options: ['选项'] }, { content: '第二答', options: [] }];
function originalEvent(raw) {
  return raw.split('\n').filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6))).find((event) => event.type === 'regeneration_originals');
}

for (const mode of ['chat', 'writing']) {
  test(`${mode}: 首字前失败或再次失败后仍能取回原文，成功后清除`, async () => {
    const { post, recover, session, user } = setup(mode);
    const other = setup(mode);
    process.env.MOCK_LLM_STREAM_ERROR = '模型不可用';
    for (let n = 0; n < 2; n++) {
      const raw = await (await post('regenerate')).text();
      assert.match(raw, /模型不可用/);
      assert.deepEqual(originalEvent(raw)?.originals, originals);
      assert.deepEqual(db.prepare('SELECT id FROM messages WHERE session_id=?').all(session.id), [{ id: user.id }]);
    }
    const store = await import('../../services/session-stream-task-store.js');
    store.__testables.tasks.clear();
    store.hydrateSessionStreamTasks();
    assert.deepEqual((await recover()).originals, originals);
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

  test(`${mode}: 首字前停止可以取回原文，删除锚点后不可取回`, async () => {
    const { post, recover, user } = setup(mode);
    process.env.MOCK_LLM_STREAM_CHUNKS = '["不应出现"]';
    process.env.MOCK_LLM_STREAM_DELAYS = '[300]';
    const response = await post('regenerate');
    assert.equal((await post('regenerate')).status, 409);
    assert.equal((await (await post('stop')).json()).active, true);
    assert.deepEqual(originalEvent(await response.text())?.originals, originals);
    assert.deepEqual((await recover()).originals, originals);
    db.prepare('DELETE FROM messages WHERE id=?').run(user.id);
    assert.equal(await recover(), null);
  });
}
