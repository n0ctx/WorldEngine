import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { gunzipSync, gzipSync } from 'node:zlib';
import { buildContinuationMessages } from '../../app/turn/continuation-messages.js';
import { createRouteTestContext } from '../helpers/http.js';
import { createTestConfig, waitFor } from '../helpers/test-env.js';
import {
  insertCharacter, insertMessage, insertPersona, insertPersonaStateField, insertSession, insertSessionPersonaStateValue, insertWorld,
} from '../helpers/fixtures.js';

const ctx = createRouteTestContext('dice-routes');
const { db } = ctx.sandbox;

// 假模型：记下收到的完整请求，用来核对真正发给正文模型与状态副模型的内容
const model = { requests: [], fail: false, hangAfter: null };
const modelServer = http.createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw || '{}');
  if (!body.messages) return res.end('{}');
  model.requests.push(body);
  if (!body.stream) return res.end(JSON.stringify({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] }));
  if (model.fail) {
    res.statusCode = 400;
    return res.end('{"error":{"message":"模型不可用"}}');
  }
  res.setHeader('Content-Type', 'text/event-stream');
  if (model.hangAfter !== null) {
    if (model.hangAfter) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: model.hangAfter } }] })}\n\n`);
    return undefined;
  }
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '正文。' } }] })}\n\n`);
  return res.end('data: [DONE]\n\n');
});

before(async () => {
  await new Promise((resolve) => modelServer.listen(0, '127.0.0.1', resolve));
  const llm = { provider: 'llamacpp', base_url: `http://127.0.0.1:${modelServer.address().port}`, model: 'fake' };
  ctx.sandbox.writeConfig(createTestConfig({ llm, aux_llm: llm, writing: { llm, aux_llm: llm } }));
});
after(async () => {
  modelServer.closeAllConnections();
  await new Promise((resolve) => modelServer.close(resolve));
  await ctx.close();
});

const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const textOf = (request) => request.messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
const streams = () => model.requests.filter((request) => request.stream);
const events = (raw) => raw.split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)));

// 面数极大：两次掷出同一点数的概率可以忽略，点数相同即为沿用
const FACES = 1_000_000_000_000;

function setup(mode) {
  Object.assign(model, { requests: [], fail: false, hangAfter: null });
  const world = insertWorld(db);
  insertPersona(db, world.id, { name: '玩家' });
  const session = insertSession(db, mode === 'chat'
    ? { character_id: insertCharacter(db, world.id).id, title: '题' }
    : { world_id: world.id, mode, title: '题' });
  const base = mode === 'chat' ? `/api/sessions/${session.id}` : `/api/worlds/${world.id}/writing-sessions/${session.id}`;
  const post = async (path, body) => {
    const res = await ctx.request(`${base}/${path}`, json('POST', body ?? {}));
    return { status: res.status, raw: await res.text() };
  };
  const addDie = async (patch) => {
    const res = await ctx.request(`/api/worlds/${world.id}/dice`, json('POST', {
      name: '检定', faces: FACES, bands: [{ min: 1, max: null, prompt: '骰子要求 {{点数}}' }], ...patch,
    }));
    assert.equal(res.status, 201);
    return res.json();
  };
  const read = () => db.prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY created_at, rowid').all(session.id)
    .map((row) => ({ ...row, dice: row.dice_rolls ? JSON.parse(row.dice_rolls) : null }));
  const user = () => read().findLast((row) => row.role === 'user');
  const send = (body) => post(mode === 'chat' ? 'chat' : 'generate', { content: '撬锁', ...body });
  const edit = async (id, content) => {
    const res = await ctx.request(`/api/messages/${id}`, json('PUT', { content }));
    assert.equal(res.status, 200, await res.text());
  };
  return { world, session, post, addDie, read, user, send, edit, base };
}

for (const mode of ['chat', 'writing']) {
  test(`${mode}: 自动骰子每轮掷，手动骰子只在点亮时掷；事件、记录和提示词一致`, async () => {
    const { addDie, send, user } = setup(mode);
    const auto = await addDie({ name: '命运', trigger_mode: 'auto' });
    const manual = await addDie({ name: '撬锁' });
    await addDie({ name: '停用', trigger_mode: 'auto', enabled: 0 });

    const first = await send();
    assert.deepEqual(user().dice.results.map((r) => r.diceId), [auto.id]);
    const second = await send({ diceIds: [manual.id] });
    const { dice, id } = user();
    assert.deepEqual(dice.results.map((r) => r.name), ['命运', '撬锁']);
    assert.ok(first.raw.indexOf('dice_rolled') < first.raw.indexOf('memory_recall_done'));
    assert.deepEqual(events(second.raw).find((e) => e.type === 'dice_rolled'), { type: 'dice_rolled', messageId: id, dice });

    const prompt = textOf(streams().at(-1));
    for (const { value } of dice.results) assert.equal(prompt.split(`骰子要求 ${value}`).length, 2);
    assert.ok(prompt.indexOf('</user_input>') < prompt.indexOf('<dice_result>'));
    // 上一轮的结果不再注入
    assert.equal(prompt.split('<dice_result>').length, 2);
    // 状态副模型看到同一份要求
    await waitFor(() => model.requests.some((r) => !r.stream && textOf(r).includes(`骰子要求 ${dice.results[1].value}`)));
  });

  test(`${mode}: 没有骰子时不留记录、不发事件、不改提示词`, async () => {
    const { send, read } = setup(mode);
    const { raw } = await send();
    assert.ok(read().every((row) => row.dice === null));
    assert.doesNotMatch(raw, /dice_rolled/);
    assert.doesNotMatch(model.requests.map(textOf).join(), /dice_result/);
  });

  test(`${mode}: 重新生成与续写沿用点数，重掷才会变`, async () => {
    const { addDie, send, user, post, world } = setup(mode);
    const die = await addDie({});
    await send({ diceIds: [die.id] });
    const original = user().dice;
    // 改提示词、删骰子都不影响已掷出的一轮
    await ctx.request(`/api/dice/${die.id}`, json('PUT', { bands: [{ min: 1, max: null, prompt: '新要求 {{点数}}' }] }));

    const again = await post('regenerate', { afterMessageId: user().id });
    assert.doesNotMatch(again.raw, /dice_rolled/);
    assert.deepEqual(user().dice, original);
    assert.match(textOf(streams().at(-1)), new RegExp(`骰子要求 ${original.results[0].value}`));

    await post('continue');
    const continued = streams().at(-1);
    assert.equal(textOf(continued).split('<dice_result>').length, 2);
    const holder = continued.messages.findIndex((m) => String(m.content).includes('<dice_result>'));
    assert.equal(continued.messages[holder].role, 'user');
    assert.equal(continued.messages[holder + 1].role, 'assistant');

    const rerolled = await post('regenerate', { afterMessageId: user().id, reroll: true });
    assert.match(rerolled.raw, /dice_rolled/);
    assert.notEqual(user().dice.results[0].value, original.results[0].value);
    assert.match(textOf(streams().at(-1)), new RegExp(`新要求 ${user().dice.results[0].value}`));

    await ctx.request(`/api/dice/${die.id}`, { method: 'DELETE' });
    await post('regenerate', { afterMessageId: user().id, reroll: true });
    assert.equal(user().dice.results[0].skipped, '骰子已删除');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM world_dice WHERE world_id = ?').get(world.id).n, 0);
  });

  test(`${mode}: 首次生成失败后重试，点数不变`, async () => {
    const { addDie, send, user, post } = setup(mode);
    await addDie({ trigger_mode: 'auto' });
    model.fail = true;
    assert.match((await send()).raw, /"type":"error"/);
    const { id, dice } = user();
    model.fail = false;
    await post('regenerate', { afterMessageId: id });
    assert.deepEqual(user().dice, dice);
    assert.match(textOf(streams().at(-1)), new RegExp(`骰子要求 ${dice.results[0].value}`));
  });

  test(`${mode}: 重掷失败时正文、点数和状态都保持原样`, async () => {
    const { addDie, send, user, post, read } = setup(mode);
    await addDie({ trigger_mode: 'auto' });
    await send();
    await send();
    const before = read();
    model.fail = true;
    const { raw } = await post('regenerate', { afterMessageId: before[0].id, reroll: true });
    assert.match(raw, /dice_rolled/);
    assert.deepEqual(read(), before);
    model.fail = false;
    await post('regenerate', { afterMessageId: before[0].id, reroll: true });
    assert.notDeepEqual(user().dice, before[0].dice);
    assert.equal(read().length, 2);
  });

  for (const [label, partial] of [['首字前', ''], ['半截', '半截正文']]) {
    test(`${mode}: ${label}中断后重新生成，点数不变`, async () => {
      const { addDie, send, user, post } = setup(mode);
      await addDie({ trigger_mode: 'auto' });
      model.hangAfter = partial;
      const pending = send();
      await waitFor(() => streams().length === 1);
      if (partial) await new Promise((resolve) => setTimeout(resolve, 50));
      await post('stop');
      await pending;
      const { id, dice } = user();
      assert.equal(dice.status, 'rolled');
      model.hangAfter = null;
      await post('regenerate', { afterMessageId: id });
      assert.deepEqual(user().dice, dice);
    });
  }

  test(`${mode}: 编辑玩家消息后重掷同一批骰子；内容没变则沿用`, async () => {
    const { addDie, send, user, post, edit } = setup(mode);
    const die = await addDie({});
    await send({ diceIds: [die.id] });
    const { id, dice } = user();
    await edit(id, '撬锁');
    await post('regenerate', { afterMessageId: id });
    assert.deepEqual(user().dice, dice);
    await edit(id, '改成踹门');
    assert.equal(user().dice.status, 'stale');
    const { raw } = await post('regenerate', { afterMessageId: id });
    assert.match(raw, /dice_rolled/);
    assert.equal(user().dice.status, 'rolled');
    assert.deepEqual(user().dice.results.map((r) => r.diceId), [die.id]);
    assert.notEqual(user().dice.results[0].value, dice.results[0].value);
  });

  test(`${mode}: 没掷过的旧消息重新生成不会补掷，主动重掷才掷自动骰子`, async () => {
    const { addDie, session, user, post } = setup(mode);
    const { id } = insertMessage(db, session.id, { role: 'user', content: '旧消息', created_at: 1 });
    insertMessage(db, session.id, { role: 'assistant', content: '旧回复', created_at: 2 });
    await addDie({ trigger_mode: 'auto' });
    await post('regenerate', { afterMessageId: id });
    assert.equal(user().dice, null);
    await post('regenerate', { afterMessageId: id, reroll: true });
    assert.equal(user().dice.results.length, 1);
  });

  test(`${mode}: 代拟玩家发言不带骰子；重掷按回退后的状态取面数`, async () => {
    const { addDie, send, read, post, session, world, user } = setup(mode);
    const field = insertPersonaStateField(db, world.id, { field_key: 'luck', label: '运气', type: 'number', default_value: '7' });
    await addDie({ trigger_mode: 'auto', face_source: 'persona_state', field_id: field.id });
    await send();
    await waitFor(() => db.prepare('SELECT state_baseline_json FROM sessions WHERE id = ?').get(session.id).state_baseline_json);
    await waitFor(() => db.prepare('SELECT COUNT(*) AS n FROM turn_records WHERE session_id = ?').get(session.id).n === 1);
    insertSessionPersonaStateValue(db, session.id, world.id, { field_key: 'luck', runtime_value_json: '99' });
    await send();
    assert.equal(user().dice.results[0].faces, 99);
    model.requests = [];
    await post('impersonate');
    assert.doesNotMatch(model.requests.map(textOf).join(), /dice_result/);
    await post('regenerate', { afterMessageId: read()[0].id, reroll: true });
    assert.equal(user().dice.results[0].faces, 7);
  });

  test(`${mode}: 分支、切换版本、删除消息后，骰子记录跟着故事走`, async () => {
    const { addDie, send, read, post, base, session } = setup(mode);
    await addDie({ trigger_mode: 'auto' });
    await send();
    await send();
    const before = read().map((row) => row.dice);
    assert.equal((await post('versions/fork', { messageId: read()[1].id })).status, 200);
    assert.equal(read().length, 2);
    const { versions } = await (await ctx.request(`${base}/versions`)).json();
    await post('versions/switch', { versionId: versions[0].id });
    assert.deepEqual(read().map((row) => row.dice), before);
    await ctx.request(`/api/sessions/${session.id}/messages/${read()[2].id}`, { method: 'DELETE' });
    assert.deepEqual(read().map((row) => row.dice), before.slice(0, 2));
  });

  test(`${mode}: 刷新恢复时任务快照里有骰子结果`, async () => {
    const { addDie, send, user, post, base } = setup(mode);
    await addDie({ trigger_mode: 'auto' });
    model.hangAfter = '一半';
    const pending = send();
    await waitFor(() => streams().length === 1);
    const { task } = await (await ctx.request(`${base}/recover-stream`)).json();
    assert.deepEqual(task.messages.at(-1).dice_rolls, user().dice);
    await post('stop');
    await pending;
  });

  test(`${mode}: 参数格式不对时不保存玩家消息；未知骰子不阻断发送`, async () => {
    const { send, read, user, post } = setup(mode);
    assert.equal((await send({ diceIds: 'x' })).status, 400);
    assert.equal((await send({ diceIds: [1] })).status, 400);
    assert.equal(read().length, 0);
    await send({ diceIds: ['ghost'] });
    assert.equal(user().dice.results[0].skipped, '骰子已删除');
    assert.equal((await post('regenerate', { afterMessageId: user().id, reroll: 'yes' })).status, 400);
  });

  test(`${mode}: 上下文超限裁剪资料时，骰子结果仍在`, async () => {
    const { addDie, send, session, user } = setup(mode);
    await addDie({ trigger_mode: 'auto' });
    for (let i = 0; i < 4; i++) {
      insertMessage(db, session.id, { role: 'user', content: `旧${i}${'远古往事'.repeat(6000)}`, created_at: i * 2 + 1 });
      insertMessage(db, session.id, { role: 'assistant', content: '历史回复'.repeat(6000), created_at: i * 2 + 2 });
    }
    await send();
    const prompt = textOf(streams().at(-1));
    assert.match(prompt, new RegExp(`骰子要求 ${user().dice.results[0].value}`));
  });
}

test('writing: 空输入的结果记在正文上，续写用这一次而不是上次玩家消息的点数', async () => {
  const { addDie, send, post, read } = setup('writing');
  await addDie({ trigger_mode: 'auto' });
  await send();
  await post('generate', { content: '' });
  const [user, , reply] = read();
  assert.equal(reply.role, 'assistant');
  assert.notEqual(reply.dice.results[0].value, user.dice.results[0].value);
  await post('continue');
  const prompt = textOf(streams().at(-1));
  assert.match(prompt, new RegExp(`骰子要求 ${reply.dice.results[0].value}`));
  assert.doesNotMatch(prompt, new RegExp(`骰子要求 ${user.dice.results[0].value}`));
});

test('没有掷骰列的旧故事版本仍能切回', async () => {
  const { send, read, post, base } = setup('chat');
  await send();
  await post('versions/fork', { messageId: read()[0].id });
  const { versions: [{ id }] } = await (await ctx.request(`${base}/versions`)).json();
  const data = JSON.parse(gunzipSync(db.prepare('SELECT snapshot FROM story_versions WHERE id = ?').get(id).snapshot));
  for (const row of data.tables.messages) delete row.dice_rolls;
  db.prepare('UPDATE story_versions SET snapshot = ? WHERE id = ?').run(gzipSync(JSON.stringify(data)), id);
  assert.equal((await post('versions/switch', { versionId: id })).status, 200);
  assert.deepEqual(read().map((row) => row.dice), [null, null]);
});

for (const mode of ['chat', 'writing']) {
  test(`${mode}: 预填续写以 AI 回复收尾，骰子结果在它前面的玩家消息里`, async () => {
    const { addDie, send, session, user } = setup(mode);
    await addDie({ trigger_mode: 'auto' });
    await send();
    const { buildTurnContext } = await import('../../app/turn/build-turn-context.js');
    const { messages } = await buildTurnContext(mode, session.id, { continuation: true, dice: user().dice });
    const prefill = buildContinuationMessages(messages, '', { usePrefill: true });
    assert.equal(prefill.at(-1).role, 'assistant');
    assert.match(String(prefill.at(-2).content), new RegExp(`骰子要求 ${user().dice.results[0].value}`));
  });
}

test('配置接口：校验错误回 400，不存在回 404', async () => {
  const { world, addDie } = setup('chat');
  const die = await addDie({});
  assert.equal((await ctx.request(`/api/worlds/none/dice`)).status, 404);
  assert.equal((await ctx.request(`/api/worlds/${world.id}/dice`, json('POST', { name: '' }))).status, 400);
  assert.equal((await ctx.request('/api/dice/none', json('PUT', { name: 'x' }))).status, 404);
  assert.equal((await ctx.request(`/api/dice/${die.id}`, json('PUT', { faces: 1 }))).status, 400);
  assert.equal((await ctx.request(`/api/worlds/${world.id}/dice/reorder`, json('PUT', { orderedIds: null }))).status, 400);
  assert.equal((await ctx.request(`/api/dice/${die.id}`, { method: 'DELETE' })).status, 204);
  assert.deepEqual(await (await ctx.request(`/api/worlds/${world.id}/dice`)).json(), []);
});
