import test, { after } from 'node:test';
import assert from 'node:assert/strict';

import { createTestSandbox, freshImport } from '../../backend/tests/helpers/test-env.js';

const sandbox = createTestSandbox('assistant-workspace-mechanics');
sandbox.setEnv();

const { createWorkspace } = await freshImport('assistant/server/workspace/index.js');
const { buildTools } = await freshImport('assistant/server/tools/index.js');

after(() => sandbox.cleanup());

const world = (name) => ({ kind: 'world', data: { name, profile: { 时间: '1024-03-05' } } });
const field = (target, label, extra = {}) => ({ kind: 'field', data: { target, label, type: 'number', min: 0, max: 100, default: 50, ...extra } });
const entry = (title, extra = {}) => ({ kind: 'entry', data: { title, content: '正文', ...extra } });
const when = (title, name, op, value) => entry(title, { conditions: [{ field: name, op, value }] });
const refOf = (receipt, kind) => receipt.match(new RegExp(`${kind}:[\\w.-]+`))[0];
const createTool = (ws) => buildTools(ws).find((t) => t.function.name === 'create');

async function setup(name, ...items) {
  const ws = createWorkspace({});
  return { ws, receipt: await ws.createMany([world(name), ...items]) };
}

test('条件：枚举和布尔的 = 换成文字比较，数值的 等于 换成 =，写错的层名按唯一字段名认', async () => {
  const { ws } = await setup('cond-ok',
    field('persona', '生命'), field('world', '宵禁', { type: 'enum', options: ['无', '宵禁', '半宵禁'], default: '无', min: undefined, max: undefined }),
    field('persona', '中毒', { type: 'boolean', default: false, min: undefined, max: undefined }));
  const cond = async (...args) => JSON.parse(ws.read(refOf(await ws.create('entry', when(args.join(), ...args).data), 'entry'))).conditions[0];
  assert.deepEqual(await cond('世界.宵禁', '=', '宵禁'), { field: '世界.宵禁', op: '等于', value: '宵禁' });
  assert.equal((await cond('世界.宵禁', '!=', '无')).op, '不包含');
  assert.equal((await cond('世界.宵禁', '!=', '宵禁')).op, '!=', '「不包含 宵禁」会误伤「半宵禁」');
  assert.deepEqual(await cond('玩家.中毒', '=', true), { field: '玩家.中毒', op: '等于', value: 'true' });
  assert.equal((await cond('玩家.生命', '等于', 0)).op, '=');
  assert.equal((await cond('玖家.生命', '<', 20)).field, '玩家.生命');
});

test('条件：永远不成立的写法被拒绝并说明范围或可选值', async () => {
  const { ws } = await setup('cond-bad', field('persona', '生命'), field('world', '阶段', { type: 'enum', options: ['平静', '戒严'], default: '平静', min: undefined, max: undefined }));
  const cases = [
    [['世界.阶段', '=', '战争'], /没有取值 "战争"，可选：平静、戒严/],
    [['玩家.生命', '<', 0], /永远不成立：字段范围是 0 到 100/],
    [['玩家.生命', '>', 100], /永远不成立/],
    [['玩家.生命', '<', '很低'], /需要数字/],
    [['角色.生命', '<', 20], /条件字段 "角色.生命" 不存在/],
  ];
  for (const [args, reason] of cases) await assert.rejects(() => ws.create('entry', when('坏', ...args).data), reason);
});

test('字段没写更新规则时默认随剧情更新，写空字符串才固定', async () => {
  const { ws } = await setup('auto', field('persona', '生命'), field('persona', '血型', { update_instruction: '' }));
  assert.match(JSON.parse(ws.read('field:persona.生命')).update_instruction, /骰子结果写明数值的照数改/);
  assert.equal(JSON.parse(ws.read('field:persona.血型')).update_instruction, undefined);
});

test('机制检查：指出不会变的、没人用的状态和掷完没变化的骰子，补好后通过', async () => {
  const identity = { 性别: '男', 出生日期: '1000-01-01', 种族: '人', 出身: '港', 职业: '船工', 社会身份: ['甲'], 经历: ['乙'], 颜值: '普通', 身高: '170', 体重: '60', 发型: '短', 眼睛: '黑', 外貌特征: ['疤'], 身材特征: ['瘦'], 穿着: ['衣'] };
  const personality = { 核心性格: ['冷'], 行为习惯: ['慢'], 价值观: ['义'], 说话方式: ['短'] };
  const cards = [
    { kind: 'persona', data: { name: '旅人', system_prompt: '人设', profile: identity } },
    { kind: 'character', data: { name: '沈渡', system_prompt: '人设', first_message: '〈开场〉', profile: { ...identity, ...personality, 眼睛: '' } } },
  ];
  const { ws, receipt } = await setup('loop',
    field('persona', '生命', { update_instruction: '' }), field('character', '信任'),
    entry('前提'), entry('港口', { keywords: ['港口'] }), entry('压力', { trigger: 'llm', description: '谈到债务' }),
    when('重伤', '玩家.生命', '<', 30),
    { kind: 'dice', data: { name: '潜行', trigger: 'manual', faces: 20, bands: { '1-10': '被人看见。' } } },
    { kind: 'dice', data: { name: '意外', trigger: 'auto', faces: 20, bands: { 1: '下雨。' } } });
  assert.match(receipt, /还没有：玩家卡、角色卡/);
  assert.match(receipt, /「玩家.生命」被骰子或条件用到，却没有 update_instruction/);
  assert.match(receipt, /骰子「潜行」掷完不改变任何状态/);
  assert.match(receipt, /「角色.信任」没有任何条目或骰子用到/);
  assert.match(receipt, /骰子改变的状态没有一个会触发 state 条目/);

  const added = await ws.createMany([...cards, when('交心', '角色.信任', '>=', 60)]);
  assert.match(added, /「沈渡」里还有〈〉占位/);
  assert.match(added, /character:[\w-]+（沈渡）没填 post_prompt、profile.眼睛 → update 补上/);
  assert.doesNotMatch(added, /persona:[\w-]+（旅人）没填/);
  await ws.update(refOf(added, 'character'), { post_prompt: '不超过三段。', first_message: '雨夜。', profile: { 眼睛: '灰' } });
  const fixed = await ws.updateMany([
    { ref: 'field:persona.生命', data: { update_instruction: '受伤时减少。' } },
    { ref: refOf(receipt, 'dice'), data: { bands: { '1-10': '被人看见，生命减少 10。' } } },
  ]);
  assert.match(fixed, /机制检查：通过$/);
});

test('机制检查：按初始值掷不到的档、失败档过大时提醒', async () => {
  const { receipt } = await setup('odds', field('persona', '悟性', { default: 12 }),
    { kind: 'dice', data: { name: '探查', trigger: 'manual', faces: '玩家.悟性', bands: { '1-9': '悟性减少 1。', '10-19': '平手。', '20+': '悟性增加 1。' } } });
  assert.match(receipt, /「探查」按初始值只有 12 面，掷不到 20\+/);
  assert.match(receipt, /「探查」的 1-9 占 75%/);
});

test('机制检查只管本轮新建的世界，不评判用户原有的世界', async () => {
  const { ws } = await setup('old');
  const later = createWorkspace({ worldId: ws.session.worldId });
  assert.doesNotMatch(await later.create('entry', { title: '新条目', content: '正文' }), /机制检查|还没有/);
});

test('参数写成 JSON 文本且有写坏的转义时照常写入并说明；别的 JSON 错误指出原因', async () => {
  const ws = createWorkspace({});
  const text = JSON.stringify([world('坏转义'), entry('港口', { content: '雾X港' })]).replace('X', '\\u9the');
  const receipt = await createTool(ws).execute({ items: text });
  assert.match(receipt, /有 1 个字的转义写坏了，已略去/);
  assert.equal(JSON.parse(ws.read('entries', { full: true }))[0].content, '雾港');
  const tail = await createTool(ws).execute({ items: `${JSON.stringify([entry('码头')])}}]` });
  assert.match(tail, /^已创建 entry:[\w-]+（码头/);
  const failed = await createTool(ws).execute({ items: '[{"kind":"entry"' });
  assert.match(failed.error, /不是合法 JSON/);
});
