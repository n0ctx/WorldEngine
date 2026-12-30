import test, { after } from 'node:test';
import assert from 'node:assert/strict';

import { createTestSandbox, freshImport } from '../../backend/tests/helpers/test-env.js';

const sandbox = createTestSandbox('assistant-workspace-batch');
sandbox.setEnv();

const { createWorkspace } = await freshImport('assistant/server/workspace/index.js');
const { buildTools } = await freshImport('assistant/server/tools/index.js');

after(() => sandbox.cleanup());

const refsOf = (message, kind) => message.match(new RegExp(`${kind}:[\\w.-]+`, 'g')) ?? [];
const toolsOf = (ws) => Object.fromEntries(buildTools(ws).map((t) => [t.function.name, t]));
const count = (table, worldId) => sandbox.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE world_id = ?`).get(worldId).n;

async function newWorld(name) {
  const ws = createWorkspace({});
  await ws.create('world', { name, profile: { 时间: '1024-03-05' } });
  return ws;
}

test('create items：一次建字段、条目、玩家卡、角色卡，条目条件与卡片 state 可引用同批新建的字段', async () => {
  const ws = await newWorld('batch-create');
  const worldId = ws.session.worldId;
  const receipt = await ws.createMany([
    { kind: 'character', data: { name: '沈渡', state: { 好感度: 40 } } },
    { kind: 'entry', data: { title: '濒死', content: '呼吸微弱。', conditions: [{ field: '玩家.生命', op: '<', value: 30 }] } },
    { kind: 'field', data: { target: 'persona', label: '生命', type: 'number', min: 0, max: 100, default: 100 } },
    { kind: 'field', data: { target: 'character', label: '好感度', type: 'number' } },
    { kind: 'persona', data: { name: '旅人', state: { 生命: 80 } } },
  ]);

  assert.match(receipt, /^已创建 5 项：/);
  const [charRef] = refsOf(receipt, 'character');
  const [entryRef] = refsOf(receipt, 'entry');
  assert.ok(receipt.indexOf(charRef) < receipt.indexOf(entryRef), '回执按传入顺序列出');
  assert.equal(JSON.parse(ws.read(charRef)).state.好感度, 40);
  assert.equal(JSON.parse(ws.read('persona')).state.生命, 80);
  const entry = JSON.parse(ws.read(entryRef));
  assert.equal(entry.trigger, 'state');
  assert.equal(entry.conditions[0].field, '玩家.生命');
  assert.equal(count('personas', worldId), 1, '新世界自带的空白玩家卡被直接填写');
});

test('create items：写入合格的项，只退回不合格的，并指出是第几项；全部不合格时什么都不写', async () => {
  const ws = await newWorld('batch-reject');
  const worldId = ws.session.worldId;
  const before = count('world_prompt_entries', worldId);
  const bad = [
    { kind: 'entry', data: { title: '缺正文' } },
    { kind: 'field', data: { target: 'persona', label: '体力', type: 'integer' } },
  ];

  await assert.rejects(() => ws.createMany([{ kind: 'entry', data: { title: '合格条目', content: '正文' } }, ...bad]), (err) => {
    assert.equal(err.partial, true);
    assert.match(err.message, /^部分完成（已写入 1 项，未写入 2 项）。已写入：entry:[\w-]+（合格条目，trigger=always）/);
    assert.match(err.message, /第 2 项 entry「缺正文」 — 缺少 content；第 3 项 field「体力」 — type 只能是.*只把未写入的项改好重发/);
    return true;
  });
  assert.equal(count('world_prompt_entries', worldId), before + 1);
  await assert.rejects(() => ws.createMany(bad), /^Error: 整批未写入（共 2 项，2 项有问题）/);
  assert.equal(count('world_prompt_entries', worldId), before + 1);
  assert.throws(() => ws.read('field:persona.体力'), /没有字段/);
});

test('create items：世界和它的内容可以同批新建；重发时沿用已建的世界，同名内容不重复', async () => {
  const ws = createWorkspace({});
  const items = [
    { kind: 'entry', data: { title: '潮汐', content: '正文', token: 0 } },
    { kind: 'world', data: { name: '同批世界', profile: { 时间: '2187年10月4日 21:00' } } },
    { kind: 'persona', data: { name: '旅人', profile: { 职业: '信使', 核心性格: ['冷静'] }, state: { 体力: 40 } } },
    { kind: 'field', data: { target: 'persona', label: '体力', type: 'number', min: 0, max: 100 } },
  ];
  const receipt = await ws.createMany(items);
  assert.match(receipt, /^已创建 4 项：entry:.*world:[\w-]+（同批世界）/);
  assert.match(receipt, /未保存：核心性格（玩家卡只存身份和外貌/);
  assert.equal(JSON.parse(ws.read('world')).profile.时间, '2187-10-04T21:00');
  assert.equal(JSON.parse(ws.read('persona')).state.体力, 40);
  assert.equal(JSON.parse(ws.read('entries', { full: true }))[0].token, 0, 'token: 0 原样保存');

  const before = [count('world_prompt_entries', ws.session.worldId), count('personas', ws.session.worldId)];
  await assert.rejects(() => ws.createMany(items), /部分完成（已写入 1 项，未写入 3 项）.*沿用并按这次的内容更新.*已有同名的 persona:/);
  assert.deepEqual([count('world_prompt_entries', ws.session.worldId), count('personas', ws.session.worldId)], before);
  const resumed = createWorkspace({ worldId: ws.session.worldId, builtWorldId: ws.session.worldId });
  await resumed.createMany([{ kind: 'world', data: { name: ' 同批世界 ', description: '新简介', profile: { 时间: '2187-10-04' } } }]);
  assert.equal(JSON.parse(resumed.read('world')).description, '新简介', '下一次运行里重发也沿用，并写入新内容');
  assert.equal(JSON.parse(ws.read('worlds')).filter((w) => w.includes('同批世界')).length, 1);
});

test('create items：世界写错时什么都不写；一次两个世界、项数超过上限被拒', async () => {
  const ws = await newWorld('batch-limits');
  const entry = { kind: 'entry', data: { title: 'a', content: 'b' } };
  await assert.rejects(() => ws.createMany([{ kind: 'world', data: { name: '没有时间' } }, entry]), /^Error: 整批未写入（共 2 项，1 项有问题）：第 1 项 world「没有时间」/);
  for (const 时间 of ['公元前300-01-01', '2187-10-04 3:00 PM']) await assert.rejects(() => ws.create('world', { name: '坏时间', profile: { 时间 } }), /时间格式无效/);
  assert.equal(count('world_prompt_entries', ws.session.worldId), 0, '世界没建成时内容不能落到原来的世界');
  const world = { kind: 'world', data: { name: 'w2', profile: { 时间: '1024-03-05' } } };
  await assert.rejects(() => ws.createMany([world, world]), /一次只能建一个世界/);
  const many = Array.from({ length: 41 }, (_, i) => ({ kind: 'entry', data: { title: `条目${i}`, content: '正文' } }));
  await assert.rejects(() => ws.createMany(many), /一次最多 40 项，收到 41 项/);
  await assert.rejects(() => ws.createMany([]), /不能为空数组/);
  await assert.rejects(() => ws.createMany('entry'), /必须是数组/);
});

test('update / set_state / delete 批量：整批校验后逐项写入', async () => {
  const ws = await newWorld('batch-update');
  await ws.createMany([
    { kind: 'field', data: { target: 'character', label: '好感度', type: 'number', min: 0, max: 100 } },
    { kind: 'entry', data: { title: '甲', content: '甲的正文' } },
    { kind: 'entry', data: { title: '乙', content: '乙的正文' } },
    { kind: 'character', data: { name: '沈渡' } },
    { kind: 'character', data: { name: '闻雪' } },
  ]);
  const [e1, e2] = JSON.parse(ws.read('entries')).map((e) => e.ref);
  const [c1, c2] = ws.read('characters').match(/character:[\w-]+/g);

  const updated = await ws.updateMany([
    { ref: e1, data: { description: '改过' } },
    { ref: c1, data: { description: '医师' } },
  ]);
  assert.match(updated, /^已更新 2 项：/);
  assert.equal(JSON.parse(ws.read(e1)).description, '改过');
  assert.equal(JSON.parse(ws.read(c1)).description, '医师');

  await assert.rejects(
    () => ws.updateMany([{ ref: e1, data: { description: '不该写入' } }, { ref: 'entry:missing', data: { title: 'x' } }]),
    /整批未写入（共 2 项，1 项有问题）：第 2 项 entry:missing：条目 entry:missing 不存在/,
  );
  assert.equal(JSON.parse(ws.read(e1)).description, '改过');

  assert.match(await ws.setStateMany([{ ref: c1, values: { 好感度: 10 } }, { ref: c2, values: { 好感度: 20 } }]), /^已更新 2 项/);
  assert.equal(JSON.parse(ws.read(c2)).state.好感度, 20);
  await assert.rejects(
    () => ws.setStateMany([{ ref: c1, values: { 好感度: 30 } }, { ref: e1, values: { 好感度: 1 } }]),
    /第 2 项 entry:[\w-]+：set_state 只用于/,
  );
  assert.equal(JSON.parse(ws.read(c1)).state.好感度, 10);

  await assert.rejects(() => ws.removeMany([e1, 'entry:missing']), /整批未写入/);
  assert.match(await ws.removeMany([e1, e2, c2]), /^已删除 3 项：/);
  assert.deepEqual(JSON.parse(ws.read('entries')), []);
});

test('落库中途出错：逐项报告已写入与未写入，工具层标记 partial', async () => {
  const ws = await newWorld('batch-partial');
  await ws.createMany([
    { kind: 'entry', data: { title: '甲', content: '甲' } },
    { kind: 'entry', data: { title: '乙', content: '乙' } },
    { kind: 'entry', data: { title: '丙', content: '丙' } },
  ]);
  const [e1, e2, e3] = JSON.parse(ws.read('entries')).map((e) => e.ref);
  // 校验通过之后、落库之前，第二项被别处删掉：模拟落库中途的意外失败
  sandbox.db.exec(`CREATE TRIGGER fail_second BEFORE DELETE ON world_prompt_entries WHEN OLD.id = '${e2.slice(6)}' BEGIN SELECT RAISE(ABORT, '磁盘写入失败'); END`);
  try {
    const res = await toolsOf(ws).delete.execute({ refs: [e1, e2, e3] });
    assert.equal(res.success, false);
    assert.equal(res.partial, true);
    assert.match(res.error, /^部分完成（已写入 1 项，未写入 2 项）。已写入：entry:/);
    assert.match(res.error, /第 2 项 entry:[\w-]+ — .*磁盘写入失败；第 3 项 entry:[\w-]+ — 未执行/);
    assert.match(res.error, /先 read 核对，不要整批重发/);
  } finally {
    sandbox.db.exec('DROP TRIGGER fail_second');
  }
  assert.deepEqual(JSON.parse(ws.read('entries')).map((e) => e.ref), [e2, e3]);
});

test('工具层：items / refs 走批量，describe 汇总资源类型；字段误放顶层与 JSON 文本的 data 都能用', async () => {
  const ws = await newWorld('batch-tools');
  const tools = toolsOf(ws);
  const items = [
    { kind: 'entry', data: { title: '甲', content: '甲' } },
    { kind: 'entry', data: { title: '乙', content: '乙' } },
    { kind: 'field', data: { target: 'world', label: '潮位', type: 'text' } },
  ];
  assert.deepEqual(tools.create.describe({ items }), { summary: 'entry×2 field×1', target: 'entry', targets: ['entry', 'field'] });
  assert.match(await tools.create.execute({ items }), /^已创建 3 项/);

  assert.match(await tools.create.execute({ kind: 'entry', title: '顶层字段', content: '正文' }), /已创建 entry:/);
  assert.match(await tools.create.execute({ kind: 'entry', data: JSON.stringify({ title: 'JSON 文本', content: '正文' }) }), /已创建 entry:/);

  const refs = JSON.parse(ws.read('entries')).map((e) => e.ref);
  assert.deepEqual(tools.delete.describe({ refs }).targets, ['entry']);
  assert.match(await tools.delete.execute({ refs }), /^已删除 4 项/);
});
