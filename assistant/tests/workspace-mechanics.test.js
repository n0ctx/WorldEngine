import test, { after } from 'node:test';
import assert from 'node:assert/strict';

import { createTestSandbox, freshImport } from '../../backend/tests/helpers/test-env.js';

const sandbox = createTestSandbox('assistant-workspace-mechanics');
sandbox.setEnv();

const { createWorkspace } = await freshImport('assistant/server/workspace/index.js');
const { finalReading, PROOF_HEADER } = await freshImport('assistant/server/workspace/design-review.js');
const { openingNotes } = await freshImport('assistant/server/workspace/opening-check.js');
const { beginReview, setDesign } = await freshImport('assistant/server/workspace/review-session.js');
const { wrapToolEvents } = await freshImport('assistant/server/tools/adapter.js');
const { buildTools, buildWrappedTools } = await freshImport('assistant/server/tools/index.js');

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
  assert.equal((await cond('世界.宵禁', '!=', '无')).op, '!=');
  assert.equal((await cond('世界.宵禁', '包含', '宵')).op, '包含', '只写选项里的几个字也可能成立');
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
  const portrait = ['核心标签', '外貌特征', '气质表现', '过去经历', '外在性格', '内在性格', '性格优点', '性格缺陷', '世界观', '价值观'].map((item) => `${item}：${'甲'.repeat(45)}`).join('\n');
  const cards = [
    { kind: 'persona', data: { name: '旅人', system_prompt: `${portrait}\n方法论：乙`, profile: identity } },
    { kind: 'character', data: { name: '沈渡', system_prompt: portrait, first_message: '[填：开场]', profile: { ...identity, ...personality, 眼睛: '' } } },
  ];
  const { ws, receipt } = await setup('loop',
    field('persona', '生命', { update_instruction: '' }), field('persona', '身手', { default: 20 }), field('character', '信任'),
    entry('前提'), entry('港口', { keywords: ['港口'] }), entry('压力', { trigger: 'llm', description: '谈到债务' }),
    when('重伤', '玩家.生命', '<', 30),
    { kind: 'dice', data: { name: '潜行', trigger: 'manual', faces: '玩家.身手', bands: { '1-10': '被人看见。' } } },
    { kind: 'dice', data: { name: '意外', trigger: 'auto', faces: 20, bands: { 1: '下雨。' } } });
  assert.match(receipt, /还没有：玩家卡、角色卡/);
  assert.match(receipt, /「玩家.生命」要被骰子改动或触发条目，却没有 update_instruction/);
  assert.match(receipt, /骰子「潜行」掷完不改变任何状态/);
  assert.match(receipt, /「角色.信任」没有任何条目或骰子用到/);
  assert.match(receipt, /骰子改变的状态没有一个会触发 state 条目/);

  const added = await ws.createMany([...cards, when('交心', '角色.信任', '>=', 60)]);
  assert.match(added, /「沈渡」里还有 \[填：…\] 占位/);
  assert.match(added, /character:[\w-]+（沈渡）没填 人设的「方法论」、post_prompt、profile.眼睛；开场白只有 \d+ 字.*→ update 补上/);
  assert.doesNotMatch(added, /persona:[\w-]+（旅人）没填/);
  await ws.update(refOf(added, 'character'), { system_prompt: `${portrait}\n方法论：乙`, post_prompt: '不超过三段。', first_message: '雨夜。'.repeat(30), profile: { 眼睛: '灰' } });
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
  assert.match(receipt, /还没有：.*至少两个玩家层状态/);
});

test('更新条目时，没改到的旧条件即使已不可能成立也不拦住别的修改', async () => {
  const { ws } = await setup('kept', field('persona', '生命'), field('persona', '钱'));
  const ref = refOf(await ws.create('entry', when('旧', '玩家.生命', '>', 80).data), 'entry');
  await ws.update('field:persona.生命', { max: 50 });
  await ws.update(ref, { conditions: { add: [{ field: '玩家.钱', op: '>', value: 1 }] } });
  assert.equal(JSON.parse(ws.read(ref)).conditions.length, 2);
  await assert.rejects(() => ws.update(ref, { conditions: { add: [{ field: '玩家.生命', op: '>', value: 60 }] } }), /永远不成立/);
});

test('固定不变的能力可以只决定面数，不会被要求补更新规则', async () => {
  const { receipt } = await setup('fixed', field('persona', '战力2.0', { update_instruction: '' }), field('persona', '生命'),
    { kind: 'dice', data: { name: '搏斗', trigger: 'manual', faces: '战力2.0', bands: { '1-20': '生命减少 5。', '21+': '生命增加 5。' } } });
  assert.doesNotMatch(receipt, /update_instruction/);
});

test('人物网：谁的人设都没提到别的角色、几个角色初始态度一样时提醒；写上旧账后不再提醒', async () => {
  const card = (kind, name, text, state) => ({ kind, data: { name, system_prompt: text, ...(state && { state }) } });
  const { ws, receipt } = await setup('cast', field('character', '信任', { default: 0 }),
    card('persona', '季衡', '落魄游士。'), card('character', '范沛', '秦吏，记着季衡的账。', { 信任: 5 }), card('character', '司马乐竹', '曾被范沛追捕。', { 信任: 5 }));
  assert.match(receipt, /「季衡」「范沛」的人设没提到任何别的角色/, '只提到玩家不算和别的角色有关系');
  assert.match(receipt, /几个角色的「信任」初始值都一样/);
  const fixed = await ws.updateMany([
    { ref: refOf(receipt, 'persona'), data: { system_prompt: '瞒着范沛放走了乐竹。' } },
    { ref: refOf(receipt, 'character'), data: { system_prompt: '秦吏，还在找乐竹。', state: { 信任: 20 } } },
  ]);
  assert.doesNotMatch(fixed, /没提到任何别的角色|初始值都一样/);
  const titled = await setup('cast-title', card('character', '克罗镇长', '守着账本，提防莉迪亚。'), card('character', '莉迪亚·韦恩', '姐姐被克罗推进潮门。'));
  assert.doesNotMatch(titled.receipt, /没提到任何别的角色/, '只写姓、只写名都算提到');
});

test('design 只是写在调用里的总案，不会当成资源内容', async () => {
  const ws = createWorkspace({});
  const { kind, data } = world('有总案');
  assert.match(await createTool(ws).execute({ design: { 两难: '甲或乙' }, kind, ...data }), /^已创建 world:/);
});

test('总案把关：招牌状态没建成、没人推动或尽头没有收场时提醒；写卡片前递回旧账', async () => {
  const ws = createWorkspace({});
  const receipt = await createTool(ws).execute({
    design: { 招牌状态: '世界.期限、破绽', 旧账: ['甲欠乙一条命｜三年前｜只有乙知道'] },
    items: [world('把关'), field('world', '期限', { max: 10, default: 8 }), when('催促', '世界.期限', '<=', 5), entry('错字', { content: '他攁着门。' })],
  });
  assert.match(receipt, /招牌状态「破绽」没有建成字段/);
  assert.match(receipt, /招牌状态「期限」只有 1 条 state 条目盯着/);
  assert.match(receipt, /招牌状态「期限」没有骰子推动/);
  assert.match(receipt, /招牌状态「期限」走到尽头（0 或 10）时没有条目收场/);
  assert.match(receipt, /逐条照这份旧账.*\n- 甲欠乙一条命/);
  const later = await ws.createMany([{ kind: 'character', data: { name: '攁老板', system_prompt: '攁老板守门。' } }, when('到期', '世界.期限', '<=', 0)]);
  assert.doesNotMatch(later, /逐条照这份旧账|走到尽头/, '已有卡片后不再递旧账');
  const revised = await createTool(ws).execute({ design: { 招牌状态: '期限（世界层）' } });
  assert.match(revised, /^总案已更新/);
  assert.doesNotMatch(revised, /没有建成字段/, '总案可以单独改');
});

test('机制检查只管本轮新建的世界，不评判用户原有的世界', async () => {
  const { ws } = await setup('old');
  const later = createWorkspace({ worldId: ws.session.worldId });
  assert.doesNotMatch(await later.create('entry', { title: '新条目', content: '正文' }), /机制检查|还没有/);
});

test('参数写成 JSON 文本且有写坏的转义时照常写入并说明；别的 JSON 错误指出原因', async () => {
  const ws = createWorkspace({});
  const text = JSON.stringify([world('坏转义'), entry('港口', { content: '雾X减半港' })]).replace('X', '\\u9HP');
  const receipt = await createTool(ws).execute({ items: text });
  assert.match(receipt, /有 1 个字的转义写坏了，已略去/);
  assert.equal(JSON.parse(ws.read('entries', { full: true }))[0].content, '雾HP减半港');
  const tail = await createTool(ws).execute({ items: `${JSON.stringify([entry('码头')])}}]` });
  assert.match(tail, /^已创建 entry:[\w-]+（码头/);
  const failed = await createTool(ws).execute({ items: '[{"kind":"entry"' });
  assert.match(failed.error, /不是合法 JSON/);
});

test('校对：把正文连同 ref 递回去一次，指出少见的字；换一个世界时不沿用上一份总案', () => {
  const parts = {
    entries: [{ id: 'e1', title: '门规', content: '他攁着门。' }], dice: [{ id: 'd1', prompts: [['1-5', '失手。']] }],
    personas: [{ id: 'p1', name: '攁老板', system_prompt: '攁老板守门。' }], characters: [],
    fields: [], conditions: [], watched: new Set(),
  };
  const text = finalReading({ 旧账: [{ 谁: '甲欠乙', 哪年: '三年前' }] }, parts);
  assert.match(text, /旧账「甲欠乙｜三年前」/);
  assert.match(text, /\[entry:e1 content\]\n门规｜他攁着门。/);
  assert.match(text, /\[dice:d1 bands\.1-5\]\n失手。/);
  assert.doesNotMatch(text, /多半写错了/, '名字里有的字不算错字');
  assert.match(finalReading({ 两难: '甲' }, { ...parts, personas: [] }), /多半写错了：「门规｜他攁着门。」/);
  assert.match(finalReading({ 两难: '甲' }, { ...parts, fields: [{ name: '世界.名望', type: 'number', initial: ['5'] }] }), /没有条目理会：「世界.名望」/);
  assert.equal(finalReading(undefined, parts), '');
  const session = {};
  setDesign(session, { 招牌状态: '期限' }, true);
  beginReview(session, 'w1');
  session.finalReadingAsked = true;
  setDesign(session, { 真相: '丙' }, false);
  assert.deepEqual(session.design, { 招牌状态: '期限', 真相: '丙' });
  beginReview(session, 'w2');
  assert.deepEqual([session.design, session.finalReadingAsked], [undefined, false]);
});

test('edit：items、edits 里各写各的 ref 都能一次改多个资源，对不上的那处单独退回', async () => {
  const { ws, receipt } = await setup('multi-edit', entry('甲'), entry('乙'));
  const [first, second] = receipt.match(/entry:[\w-]+/g);
  const edit = buildTools(ws).find((tool) => tool.function.name === 'edit');
  const change = (ref, to) => ({ ref, field: 'content', old_text: '正文', new_text: to });
  await edit.execute({ items: [{ ref: first, edits: [change(undefined, '一')] }, change(second, '二')] });
  const contents = () => JSON.parse(ws.read('entries', { full: true })).map((row) => row.content).sort();
  assert.deepEqual(contents(), ['一', '二']);
  const failed = await edit.execute({ edits: [{ ...change(first, '三'), old_text: '一' }, change(second, '四')] });
  assert.match(failed.error, new RegExp(`${second} content 中找不到 old_text`));
  assert.equal(failed.partial, true);
  assert.deepEqual(contents(), ['三', '二']);
});

test('骰子：单个点数的档按点数排好，不会被当成第一档', async () => {
  const { ws, receipt } = await setup('band-order', field('persona', '生命'),
    { kind: 'dice', data: { name: '搏命', trigger: 'manual', faces: 20, bands: { 20: '生命增加 5。', '1-6': '生命减少 5。', '7-19': '生命减少 1。' } } });
  assert.match(receipt, /搏命，20 面：1-6 30%，7-19 65%，20 5%/);
  assert.match(receipt, /「搏命」最好的 20 只占 5%/);
  assert.ok(ws.session.worldId);
});

test('edit：同一张玩家卡用两种 ref 写法各改一处，两处都保留', async () => {
  const { ws, receipt } = await setup('alias', { kind: 'persona', data: { name: '阿澈', system_prompt: '错字一。错字二。' } });
  const edit = buildTools(ws).find((tool) => tool.function.name === 'edit');
  const fix = (ref, old_text, new_text) => ({ ref, field: 'system_prompt', old_text, new_text });
  await edit.execute({ items: [fix('persona', '错字一', '改好一'), fix(refOf(receipt, 'persona'), '错字二', '改好二')] });
  assert.equal(JSON.parse(ws.read('persona')).system_prompt, '改好一。改好二。');
});

test('总案里的说明文字不当成字段；校对全文不随回执存下来', async () => {
  const { ws } = await setup('notes', field('world', '期限'));
  const events = [];
  const tools = buildWrappedTools(ws, (event) => events.push(event));
  const create = tools.find((tool) => tool.function.name === 'create');
  assert.doesNotMatch(await create.execute({ design: { 招牌状态: '期限，由骰子推动' } }), /没有建成字段/);
  assert.equal(events[0].summary, '总案');
  assert.match((await create.execute({ design: { 两难: '甲' }, data: { title: '丢了' } })).error, /kind 只能是/);
  const note = { function: { name: 'x' }, recordResult: true, execute: async () => `已更新\n${PROOF_HEADER}全文` };
  await wrapToolEvents(note, (event) => events.push(event)).execute({});
  assert.equal(events.at(-1).result, '已更新');
});

test('开场推演：指出一开局就生效的条目和没有条目理会的状态，角色层逐个角色算', () => {
  const state = (name, type, ...initial) => ({ name, type, initial });
  const cond = (entry_id, target_field, operator, value) => ({ entry_id, target_field, operator, value });
  const parts = {
    entries: [{ id: 'a', title: '债清' }, { id: 'b', title: '翻脸' }, { id: 'c', title: '戒严' }, { id: 'd', title: '双重', condition_logic: 'OR' }],
    fields: [state('玩家.欠账', 'number', '25'), state('角色.好感', 'number', '30', '-10'), state('世界.局势', 'enum', '太平'), state('世界.名望', 'number', '5'), state('玩家.算计', 'number', '12'), state('玩家.背包', 'list', null)],
    conditions: [cond('a', '玩家.欠账', '<=', '0'), cond('b', '角色.好感', '<=', '-10'), cond('c', '世界.局势', '等于', '戒严'), cond('d', '玩家.欠账', '>', '90'), cond('d', '世界.局势', '等于', '太平')],
    watched: new Set(['玩家.欠账', '角色.好感', '世界.局势']), dice: [{ faces: '玩家.算计' }],
  };
  const [active, ignored] = openingNotes(parts);
  assert.match(active, /一开局就生效：「翻脸」「双重」。/);
  assert.match(ignored, /没有条目理会：「世界.名望」。/);
});
