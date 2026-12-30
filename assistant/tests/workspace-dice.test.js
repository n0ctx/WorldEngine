import test, { after } from 'node:test';
import assert from 'node:assert/strict';

import { createTestSandbox, freshImport } from '../../backend/tests/helpers/test-env.js';
import { insertWorld } from '../../backend/tests/helpers/fixtures.js';

const sandbox = createTestSandbox('assistant-workspace-dice');
sandbox.setEnv();
const { createWorkspace } = await freshImport('assistant/server/workspace/index.js');
const { buildTools } = await freshImport('assistant/server/tools/index.js');
const { listDice } = await freshImport('backend/services/dice.js');
after(() => sandbox.cleanup());

const refOf = (message) => message.match(/dice:[\w-]+/)[0];
const BANDS = { '1-4': '碰响铜铃', '5-9': '留下痕迹', '10+': '无声潜入' };

function setup() {
  const world = insertWorld(sandbox.db, { name: '骰子世界' });
  const ws = createWorkspace({ worldId: world.id });
  const tools = Object.fromEntries(buildTools(ws).map((tool) => [tool.function.name, tool]));
  return { world, ws, tools, view: (ref) => JSON.parse(ws.read(ref)) };
}

test('同一批里先建状态再绑定骰子，回执与读取带概率', async () => {
  const { world, tools, view } = setup();
  const receipt = await tools.create.execute({ items: [
    { kind: 'dice', data: { name: '潜行', trigger: 'manual', faces: '玩家.敏捷', bands: BANDS } },
    { kind: 'field', data: { target: 'persona', label: '敏捷', type: 'number', default: 12 } },
  ] });
  assert.match(receipt, /按初始值 12 面：1-4 33.3%，5-9 41.7%，10\+ 25%/);
  const [die] = listDice(world.id);
  assert.deepEqual([die.face_source, die.field_label, die.trigger_mode, die.bands.at(-1).max], ['persona_state', '敏捷', 'manual', null]);
  const shown = view(refOf(receipt));
  assert.deepEqual([shown.faces, shown.initial_faces, shown.bands], ['玩家.敏捷', 12, BANDS]);
  assert.match(JSON.parse((await tools.read.execute({ ref: 'world' }))).dice[0], /潜行（manual，玩家\.敏捷）/);
});

test('概率按当前玩家卡的初始值算，并列出未命中', async () => {
  const { ws, view } = setup();
  await ws.create('persona', { name: '阿青' });
  await ws.create('field', { target: 'persona', label: '力量', type: 'number', default: 10 });
  const ref = refOf(await ws.create('dice', { name: '角力', trigger: 'manual', faces: '力量', bands: { '1-5': '输' } }));
  assert.deepEqual(view(ref).odds, { '1-5': '50%', 未命中: '50%' });
  await ws.setState('persona', { 力量: 20 });
  assert.deepEqual(view(ref).odds, { '1-5': '25%', 未命中: '75%' });
});

test('按档合并：改写、新增、null 删除；重叠时整次不写并说明怎么换', async () => {
  const { ws, view } = setup();
  const ref = refOf(await ws.create('dice', { name: '命运', trigger: 'auto', faces: 20, bands: { 1: '厄运', 20: '好运' } }));
  await ws.update(ref, { bands: { 1: '更大的厄运', '10-11': '小插曲' } });
  assert.deepEqual(view(ref).bands, { 1: '更大的厄运', '10-11': '小插曲', 20: '好运' });
  await assert.rejects(() => ws.update(ref, { bands: { '9-12': '重叠' } }), /重叠.*写成 null/);
  await assert.rejects(() => ws.update(ref, { bands: { 7: null } }), /没有 7 这一档/);
  await ws.update(ref, { bands: { '10-11': null, '9-12': '换掉' } });
  assert.deepEqual(Object.keys(view(ref).bands), ['1', '20', '9-12']);
  await ws.edit(ref, 'bands.9-12', '换掉', '巡夜人经过');
  assert.equal(view(ref).bands['9-12'], '巡夜人经过');
  assert.equal(view(ref).bands['1'], '更大的厄运');
});

test('切换面数来源、停用、排序、改名与删除', async () => {
  const { world, ws, view } = setup();
  await ws.create('field', { target: 'persona', label: '胆量', type: 'number', default: 8 });
  const make = async (name) => refOf(await ws.create('dice', { name, trigger: 'manual', faces: 6, bands: { '1-3': 'x' } }));
  const [a, b] = [await make('甲'), await make('乙')];
  await ws.update(b, { faces: '玩家.胆量', enabled: false, order: 1 });
  assert.deepEqual([view(b).faces, view(b).enabled, view(b).order, view(a).order], ['玩家.胆量', false, 1, 2]);
  await ws.update(b, { faces: '12' });
  assert.equal(listDice(world.id)[0].field_id, null);
  assert.equal(view(b).faces, 12);
  await ws.update(b, { faces: '玩家.胆量' });
  await ws.remove('field:persona.胆量');
  assert.match(view(b).faces, /已删除/);
  await ws.update(b, { name: '乙二' });
  assert.match(await ws.remove(b), /已删除.*乙二/);
  assert.throws(() => ws.read(b), /不存在/);
});

test('写错时说明怎么改，写错的不写入', async () => {
  const { world, ws, tools } = setup();
  await ws.create('field', { target: 'persona', label: '心情', type: 'text' });
  await ws.create('field', { target: 'persona', label: '运气', type: 'number' });
  const base = { name: '坏', trigger: 'auto', faces: 20, bands: { 1: 'x' } };
  const cases = [
    [{ ...base, faces: '玩家.智力' }, /没有玩家状态 "智力".*玩家\.运气/],
    [{ ...base, faces: '玩家.心情' }, /不是数值类型/],
    [{ ...base, faces: '世界.天气' }, /只能跟随玩家状态/],
    [{ ...base, faces: 1 }, /^Error: 面数必须[^：]*$/],
    [{ ...base, faces: '2d6' }, /不支持多颗相加/],
    [{ ...base, faces: undefined, trigger: 'auto' }, /faces 写整数/],
    [{ ...base, bands: { 高: 'x' } }, /bands 的键写点数/],
    [{ ...base, bands: { '5-2': 'x' } }, /终点/],
    [{ ...base, bands: {} }, /需要 bands/],
    [{ ...base, trigger: 'always' }, /trigger 只能是/],
    [{ ...base, name: '' }, /骰子名/],
  ];
  for (const [data, reason] of cases) await assert.rejects(() => ws.create('dice', data), reason);
  const batch = await tools.create.execute({ items: [{ kind: 'dice', data: base }, { kind: 'dice', data: { ...base, faces: 0 } }] });
  assert.deepEqual([batch.success, batch.partial], [false, true]);
  assert.equal(listDice(world.id).length, 1, '同批里合格的骰子照常写入');
});

test('列表带完整内容，关键词能搜到档位提示词', async () => {
  const { ws, tools } = setup();
  const ref = refOf(await ws.create('dice', { name: '遭遇', trigger: 'auto', faces: 20, bands: { 1: '黑鸦群袭来' } }));
  assert.deepEqual(JSON.parse(await tools.read.execute({ ref: 'dice', full: true }))[0].bands, { 1: '黑鸦群袭来' });
  assert.match(await tools.find.execute({ query: '黑鸦', kinds: ['dice'] }), new RegExp(ref));
});

test('同一批里：同一颗骰子出现两次、绑定到将改成文本的字段都整批不写；改成数值后可以绑定', async () => {
  const { ws, view } = setup();
  await ws.create('field', { target: 'persona', label: '智力', type: 'number', default: 10 });
  await ws.create('field', { target: 'persona', label: '见识', type: 'text' });
  const ref = refOf(await ws.create('dice', { name: '推理', trigger: 'manual', faces: 20, bands: { 1: 'x' } }));
  await assert.rejects(() => ws.updateMany([{ ref, data: { bands: { 5: 'a' } } }, { ref, data: { bands: { 6: 'b' } } }]), /整批未写入.*出现了两次/);
  await assert.rejects(() => ws.updateMany([{ ref, data: { faces: '玩家.智力' } }, { ref: 'field:persona.智力', data: { type: 'text' } }]), /整批未写入.*不是数值/);
  assert.equal(JSON.parse(ws.read('field:persona.智力')).type, 'number');
  assert.deepEqual([view(ref).bands, view(ref).faces], [{ 1: 'x' }, 20]);
  await ws.updateMany([{ ref, data: { faces: '玩家.见识' } }, { ref: 'field:persona.见识', data: { type: 'number', default: 9 } }]);
  assert.equal(view(ref).faces, '玩家.见识');
  await ws.update('field:persona.见识', { type: 'text', default: null });
  assert.match(view(ref).faces, /已不是数值/);
  assert.equal(view(ref).odds, undefined);
});

test('认得全角与 d20 写法；空 bands 不会假装成功；搜索结果给出可直接 edit 的字段名', async () => {
  const { ws, view } = setup();
  await ws.create('field', { target: 'persona', label: '敏捷', type: 'number', default: 12 });
  const ref = refOf(await ws.create('dice', { name: '全角', trigger: 'auto', faces: 'd20', bands: { '１－５': '黑鸦', '１６＋': '星光' } }));
  assert.deepEqual([view(ref).faces, view(ref).bands], [20, { '1-5': '黑鸦', '16+': '星光' }]);
  for (const [given, faces] of [['20面', 20], ['２０', 20], ['1D8', 8], ['玩家．敏捷', '玩家.敏捷']]) {
    await ws.update(ref, { faces: given });
    assert.equal(view(ref).faces, faces);
  }
  for (const bands of [null, {}]) await assert.rejects(() => ws.update(ref, { bands }), /没有要改的档/);
  assert.match(ws.find('黑鸦'), /\[bands\.1-5\]/);
});

test('同一批里建玩家卡和骰子，回执概率按新玩家的初始值算', async () => {
  const { ws } = setup();
  await ws.create('field', { target: 'persona', label: '敏捷', type: 'number', default: 10 });
  const receipt = await ws.createMany([
    { kind: 'dice', data: { name: '潜行', trigger: 'manual', faces: '敏捷', bands: { '1-5': 'x' } } },
    { kind: 'persona', data: { name: '阿青', state: { 敏捷: 20 } } },
  ]);
  assert.match(receipt, /按初始值 20 面：1-5 25%/);
});
