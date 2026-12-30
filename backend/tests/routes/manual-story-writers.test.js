import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createRouteTestContext } from '../helpers/http.js';
import { resetMockEnv } from '../helpers/test-env.js';
import { insertMessage, insertSession, insertWorld } from '../helpers/fixtures.js';

const ctx = createRouteTestContext('manual-story-writers');
const { db } = ctx.sandbox;
after(() => ctx.close());

function seed() {
  resetMockEnv();
  const world = insertWorld(db);
  const { id } = insertSession(db, { world_id: world.id, mode: 'writing' });
  insertMessage(db, id, { role: 'user', content: '寻路' });
  const anchor = insertMessage(db, id, { role: 'assistant', content: '来到渡口' });
  const session = `/api/sessions/${id}`;
  const writing = `/api/worlds/${world.id}/writing-sessions/${id}`;
  return { id, session, writing, anchor, world };
}

function write(path, body = {}, method = 'POST') {
  return ctx.request(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

// 只暂停 mock 模型的延时，不依赖 HTTP 请求在指定毫秒内到达。
function pauseModel(t) {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const delay = 12345;
  const timer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    if (ms !== delay) return timer(fn, ms, ...args);
    started.resolve();
    release.promise.then(fn);
  });
  return { delay, started: started.promise, resume: release.resolve };
}

for (const route of ['retitle', 'chapter-titles/1/retitle']) {
  test(`${route}：模型返回前不能切换版本，返回后标题只留在原分支`, { timeout: 10000 }, async t => {
    const { id, writing, anchor } = seed();
    assert.equal((await write(`${writing}/versions/fork`, { messageId: anchor.id })).status, 200);
    const versions = async () => (await (await ctx.request(`${writing}/versions`)).json()).versions;
    const [original] = await versions();
    const switchTo = version => write(`${writing}/versions/switch`, { versionId: version.id });
    const title = () => route === 'retitle'
      ? db.prepare('SELECT title FROM sessions WHERE id=?').pluck().get(id)
      : db.prepare('SELECT title FROM chapter_titles WHERE session_id=?').pluck().get(id);
    const before = title();
    const model = pauseModel(t);
    process.env.MOCK_LLM_COMPLETE_DELAY_MS = String(model.delay);
    process.env.MOCK_LLM_COMPLETE = '渡口迷踪';
    const pending = write(`${writing}/${route}`);
    await model.started;
    try {
      assert.equal((await switchTo(original)).status, 409);
      assert.equal((await write(`${writing}/chapter-titles/1`, { title: '抢写' }, 'PUT')).status, 409);
    } finally { model.resume(); }
    assert.equal((await (await pending).json()).title, '渡口迷踪');
    assert.equal(title(), '渡口迷踪');
    assert.equal((await switchTo(original)).status, 200);
    assert.equal(title(), before);
    assert.equal((await switchTo((await versions())[0])).status, 200);
    assert.equal(title(), '渡口迷踪');
  });
}

test('生成时同会话的手动写入返回 409，读取和其他会话不受影响', { timeout: 10000 }, async t => {
  const { session, writing, id, world } = seed();
  const other = seed();
  const entity = await (await write(`${session}/state-memory/entities`, { type: 'character', name: '船家' })).json();
  const createCard = sessionId => write(`/api/worlds/${world.id}/characters/from-entity`, {
    session_id: sessionId, entity_id: entity.entity_id, name: '船家',
  });
  const model = pauseModel(t);
  process.env.MOCK_LLM_STREAM_CHUNKS = '["回应"]';
  process.env.MOCK_LLM_STREAM_DELAYS = JSON.stringify([model.delay]);
  const pending = write(`${writing}/generate`, { content: '继续' });
  await model.started;
  const location = base => write(`${base}/state-memory/world`, { location: '渡口' }, 'PATCH');
  const read = async () => (await ctx.request(`${session}/state-memory`)).json();
  try {
    const before = await read();
    assert.equal((await createCard([id])).status, 400);
    assert.equal((await createCard(id)).status, 409);
    assert.equal(db.prepare('SELECT count(*) FROM characters WHERE world_id=?').pluck().get(world.id), 0);
    assert.equal((await location(session)).status, 409);
    assert.equal((await location(other.session)).status, 200);
    for (const [method, path] of [
      ['POST', `${writing}/retitle`], ['POST', `${writing}/chapter-titles/1/retitle`],
      ['PUT', `${session}/title`], ['PUT', `${writing}/chapter-titles/1`], ['PUT', `${session}/context/blocks/block`],
      ['DELETE', `${session}/context/blocks/block`], ['POST', `${session}/state-memory/entities`],
      ['DELETE', `${session}/state-memory/entities/entity`], ['PATCH', `${session}/world-state-values/key`],
      ['PATCH', `${session}/persona-state-values/key`], ['PATCH', `${session}/character-state-values/card/key`],
      ['DELETE', `${session}/characters/card/state-values`], ['DELETE', `${session}/world-state-values`],
    ]) {
      const response = await write(path, { session_id: id, title: '抢写' }, method);
      assert.equal(response.status, 409, path);
    }
    assert.deepEqual(await read(), before);
  } finally {
    await write(`${writing}/stop`);
    model.resume();
    await (await pending).text();
  }
  assert.equal((await createCard(id)).status, 201);
});

test('后台队列未清空时不排队写入，空闲后可重试', { timeout: 10000 }, async () => {
  const { id, writing } = seed();
  await ctx.ensureServer();
  const { enqueue } = await import('../../utils/async-queue.js');
  const gate = Promise.withResolvers();
  const queued = enqueue(id, () => gate.promise);
  const rename = () => write(`${writing}/chapter-titles/1`, { title: '归途' }, 'PUT');
  try {
    assert.equal((await rename()).status, 409);
  } finally { gate.resolve(); await queued; }
  assert.deepEqual(await (await rename()).json(), { success: true });
  assert.equal(db.prepare('SELECT title FROM chapter_titles WHERE session_id=?').pluck().get(id), '归途');
});
