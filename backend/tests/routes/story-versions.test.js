import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRouteTestContext } from '../helpers/http.js';
import { resetMockEnv, waitFor } from '../helpers/test-env.js';
import { insertCharacter, insertWorld, insertMessage, insertSession, insertTurnRecord } from '../helpers/fixtures.js';

const ctx = createRouteTestContext('story-version-routes');
const { db, root } = ctx.sandbox;
after(() => ctx.close());
function seed(mode) {
  resetMockEnv();
  const world = insertWorld(db);
  const { id } = insertSession(db, mode === 'chat' ? { character_id: insertCharacter(db, world.id).id } : { world_id: world.id, mode });
  const base = mode === 'chat' ? `/api/sessions/${id}` : `/api/worlds/${world.id}/writing-sessions/${id}`;
  const add = (role, content) => insertMessage(db, id, { role, content, created_at: 42 });
  const question = add('user', '去哪里');
  const anchor = add('assistant', '渡口');
  add('user', '找谁');
  const last = add('assistant', '船家');
  insertTurnRecord(db, id, { round_index: 2, summary: '来找船家' });
  db.prepare('INSERT INTO daily_entries (id,session_id,date_str,date_display,summary,triggered_by_round_index,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, id, '1000-03-11', '三月十一', '乘船', 2, 42);
  const dir = path.join(root, 'daily', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '1000-03-11.md'), '原本的日记');
  const post = (route, body = {}) => ctx.request(`${base}/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const list = async () => (await (await ctx.request(`${base}/versions`)).json()).versions;
  const messages = () => db.prepare('SELECT content FROM messages WHERE session_id=? ORDER BY rowid').all(id).map(m => m.content);
  const diary = () => ctx.request(`/api/sessions/${id}/daily-entries/1000-03-11`);
  return { id, base, question, anchor, last, post, list, messages, diary, add };
}
for (const mode of ['chat', 'writing']) {
  test(`${mode}: 分岔后往返切换保留各自进展、摘要与同日期的日记`, async () => {
    const { id, post, list, anchor, messages, diary, add } = seed(mode);
    const foreign = seed(mode);
    assert.equal((await post('versions/fork', { messageId: foreign.anchor.id })).status, 404);
    assert.equal((await post('versions/fork', { messageId: anchor.id, label: '走水路' })).status, 200);
    assert.deepEqual(messages(), ['去哪里', '渡口']);
    assert.equal((await diary()).status, 404);
    assert.equal(db.prepare('SELECT count(*) AS n FROM turn_records WHERE session_id=?').get(id).n, 0);
    add('user', '改骑马');
    const [river] = await list();
    assert.equal(river.label, '走水路');
    assert.equal((await foreign.post('versions/switch', { versionId: river.id })).status, 404);
    assert.equal((await post('versions/switch', { versionId: river.id })).status, 200);
    assert.deepEqual(messages(), ['去哪里', '渡口', '找谁', '船家']);
    assert.equal((await (await diary()).json()).content, '原本的日记');
    assert.equal(db.prepare('SELECT summary FROM turn_records WHERE session_id=?').get(id).summary, '来找船家');
    const [horse] = await list();
    assert.equal((await post('versions/switch', { versionId: horse.id })).status, 200);
    assert.deepEqual(messages(), ['去哪里', '渡口', '改骑马']);
    assert.equal((await diary()).status, 404);
    assert.equal((await list())[0].label, '走水路');
  });
  test(`${mode}: 生成中原文仍可读；取消不替换，成功后能切回原稿`, async () => {
    const { post, question, messages, list, diary } = seed(mode);
    const original = messages();
    process.env.MOCK_LLM_STREAM_CHUNKS = '["候选","后文"]';
    process.env.MOCK_LLM_STREAM_DELAYS = '[0,600]';
    const pending = await post('regenerate', { afterMessageId: question.id });
    assert.deepEqual(messages(), original);
    assert.equal((await post('versions/fork', { messageId: question.id })).status, 409);
    await post('stop');
    await pending.text();
    assert.deepEqual(messages(), original);
    assert.deepEqual(await list(), []);
    assert.equal((await diary()).status, 200);
    process.env.MOCK_LLM_STREAM_DELAYS = '[0]';
    process.env.MOCK_LLM_STREAM_CHUNKS = '["山里"]';
    const raw = await (await post('regenerate', { afterMessageId: question.id })).text();
    assert.match(raw, /山里/);
    assert.deepEqual(messages(), ['去哪里', '山里']);
    const [prior] = await list();
    assert.equal(prior.messageCount, 4);
    assert.equal((await post('versions/switch', { versionId: prior.id })).status, 200);
    assert.deepEqual(messages(), original);
  });
  test(`${mode}: 替换正文写库失败，整轮撤销且仍能重试`, async () => {
    const { post, question, messages, list } = seed(mode);
    const original = messages();
    process.env.MOCK_LLM_STREAM_CHUNKS = '["写入失败"]';
    db.exec("CREATE TRIGGER fail_new BEFORE INSERT ON messages WHEN NEW.content='写入失败' BEGIN SELECT RAISE(ABORT,'blocked'); END");
    try {
      const raw = await (await post('regenerate', { afterMessageId: question.id })).text();
      assert.match(raw, /"type":"error"/);
      assert.deepEqual(messages(), original);
      assert.deepEqual(await list(), []);
    } finally { db.exec('DROP TRIGGER fail_new'); }
    process.env.MOCK_LLM_STREAM_CHUNKS = '["成功"]';
    await (await post('regenerate', { afterMessageId: question.id })).text();
    await waitFor(() => messages().at(-1) === '成功');
  });
}
