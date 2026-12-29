import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { countTokens } from '../../utils/token-counter.js';
import { createTestSandbox, freshImport } from '../helpers/test-env.js';
import { insertWorld, insertSession } from '../helpers/fixtures.js';

const sandbox = createTestSandbox('memory-expired');
sandbox.setEnv();
after(() => sandbox.cleanup());

const {
  upsertEntity, upsertPresence, upsertProfileField, upsertThread, listThreads, rollbackStateMemory,
  upsertDynamicState, upsertRelation,
} = await freshImport('backend/db/queries/state-memory.js');
const { applyStateMemoryOps } = await freshImport('backend/memory/state-memory-apply.js');
const { renderStoryState } = await freshImport('backend/memory/state-memory-render.js');
const { renderStoryStateSection } = await freshImport('backend/prompts/segments.js');

function scene() {
  const worldId = insertWorld(sandbox.db).id;
  const sessionId = insertSession(sandbox.db, { world_id: worldId }).id;
  upsertEntity(sessionId, { entityId: 'a', seq: 1, type: 'character', name: '林晚', aliasesJson: '["小晚"]' }, 1);
  upsertPresence(sessionId, 1, ['a']);
  upsertProfileField(sessionId, 'a', 'occupation', '"掌柜"', '', 1);
  upsertProfileField(sessionId, 'a', 'background', JSON.stringify(['年少时在旧港学过珠算。'.repeat(12)]), '', 1);
  const advance = (round, value) => applyStateMemoryOps({
    sessionId, worldId, round, ops: [{ op: 'set_world', key: 'time', value }], turnText: '', realDate: false,
  });
  advance(1, '1000-03-15T08:00');
  const thread = (seq, content, extra = {}, round = 1) => upsertThread(sessionId, {
    threadId: `t${seq}`, seq, kind: '承诺', participantsJson: '["a"]', content, openedRound: 1,
    deadline: '1000-03-15', ...extra,
  }, round);
  const opts = { worldId, lastAssistant: '小晚说好要归还账本。', userMessage: '林晚，账本呢？' };
  const render = (userMessage = opts.userMessage, budget) => renderStoryState(sessionId, { ...opts, userMessage, budget });
  return { sessionId, opts, render, advance, thread };
}

test('点名追问旧承诺：只提示期限已过，重启不变，手动结案和回滚跟随当前版本', (t) => {
  const { sessionId, opts, render, advance, thread } = scene();
  const content = '林晚（小晚）答应归还账本';
  thread(1, content);
  assert.match(render(), /进行中：［承诺］/);
  advance(2, '1000-03-16T08:00');
  const previous = render('');
  for (const msg of ['继续', '林晚', '小晚', '去码头找船', '不要提账本', '继续写下一章，保持节奏。']) assert.equal(render(msg), previous);
  const text = render();
  t.diagnostic(`承诺：无召回 ${countTokens(previous)}，追问 ${countTokens(text)} token`);
  assert.match(text, /期限已过.*［承诺］林晚（小晚）答应归还账本.*1000-03-15.*结果未知/);
  assert.match(text, /身份：掌柜/);
  assert.doesNotMatch(text, /进行中|推进一步|失败|违约/);
  assert.ok(countTokens(text) <= countTokens(previous));
  assert.equal(listThreads(sessionId)[0].status, 'expired');
  const url = new URL('../../memory/state-memory-render.js', import.meta.url);
  const code = `import { renderStoryState } from '${url}'; process.stdout.write(renderStoryState(...${JSON.stringify([sessionId, opts])}));`;
  assert.equal(execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' }), text);
  thread(1, content, { status: 'resolved' }, 3);
  assert.equal(render(), previous);
  rollbackStateMemory(sessionId, 2);
  assert.equal(render(), text);
  rollbackStateMemory(sessionId, 1);
  assert.match(render(), /进行中：［承诺］/);
  assert.doesNotMatch(render(), /期限已过/);
});

test('只换入命中的过期债务，不召回无关类型、已关闭和无期限事项；保留本轮命中的进行中事项', () => {
  const { render, advance, thread } = scene();
  thread(1, '账本上的旧谜团', { kind: '谜团' });
  thread(2, '账本甲', { status: 'resolved' });
  thread(3, '账本乙', { status: 'failed' });
  thread(4, '账本丙', { status: 'expired', deadline: null });
  thread(5, '核对账本', { deadline: null });
  advance(2, '1000-03-16T08:00');
  const previous = render();
  thread(6, '清偿账本上的欠款', { kind: '债务', status: 'expired' }, 2);
  assert.match(render(), /期限已过.*［债务］清偿账本上的欠款/);
  assert.match(render(), /进行中：［承诺］核对账本/);
  assert.doesNotMatch(render(), /旧谜团|账本[甲乙丙]/);
  assert.ok(countTokens(render()) <= countTokens(previous));
});

test('写作禁令只约束所在分句，后面的具体追问仍能唤起旧事', () => {
  const { render, advance, thread } = scene();
  thread(1, '凭当票向许伯归还账本');
  advance(2, '1000-03-16T08:00');
  assert.match(render('不要切换视角。那张当票的事，后来呢？'), /期限已过.*凭当票/);
  assert.equal(render('不要提当票。继续写林晚。'), render(''));
});

test('宽预算下换出大段经历，保留现状、关系、活跃事项和后面的短衣着', () => {
  const { sessionId, render, advance, thread } = scene();
  upsertProfileField(sessionId, 'a', 'outfit', '["青绸外袍"]', '', 1);
  upsertDynamicState(sessionId, 'a', '密信', '藏在南窗第三块砖下', 1);
  upsertRelation(sessionId, { relationId: 'r1', seq: 1, subjectId: 'a', predicate: '受雇于', objectValue: '北岸商会' }, 1);
  thread(1, '等待渡船', { deadline: null });
  thread(2, '凭当票归还账本', { kind: '债务' });
  advance(2, '1000-03-16T08:00');
  const text = render('当票呢？', 3000);
  assert.match(text, /期限已过.*凭当票/);
  assert.match(text, /密信=藏在南窗第三块砖下/);
  assert.match(text, /受雇于→ 北岸商会/);
  assert.match(text, /进行中.*等待渡船/);
  assert.match(text, /穿着：青绸外袍/);
  assert.doesNotMatch(text, /经历：/);
  assert.ok(countTokens(text) <= countTokens(render('')));
});

test('展开模板后仍以同一轮原本会注入的文本为上限，放不下时不挤掉既有命中', () => {
  const { sessionId, opts, advance, thread } = scene();
  thread(1, '交接账本', { deadline: null });
  advance(2, '1000-03-16T08:00');
  const section = budget => renderStoryStateSection(sessionId, { ...opts, budget }, s => s.replaceAll('{{user}}', '东家'.repeat(100))).text;
  const budgets = [0, 30, 100, 118, 130, 150, 500, 3000];
  const before = budgets.map(section);
  thread(2, '归还账本给{{user}}', { status: 'expired' }, 2);
  assert.deepEqual(budgets.map(section), before);
  thread(2, '归还账本', { status: 'expired' }, 3);
  const after = budgets.map(section);
  assert.match(after.at(-1), /期限已过/);
  for (const [i, text] of after.entries()) {
    assert.ok(countTokens(text) <= countTokens(before[i]), `预算 ${budgets[i]}`);
    if (before[i].includes('交接账本')) assert.match(text, /交接账本/);
  }
});

test('无参与方的过期事项按具体内容命中，沿用同一批查询，不为旧引文另查消息', async (t) => {
  const { render, advance, thread } = scene();
  advance(2, '1000-03-16T08:00');
  const { default: db } = await import('../../db/index.js');
  const prepare = t.mock.method(db, 'prepare');
  const previous = render();
  const calls = prepare.mock.callCount();
  thread(1, '归还账本', {
    status: 'expired', participantsJson: '[]', evidenceMessageId: 'gone', evidenceContentHash: 'old', evidenceQuote: '失效引文',
  }, 2);
  prepare.mock.resetCalls();
  const text = render();
  assert.equal(prepare.mock.callCount(), calls);
  assert.ok(calls > 0);
  assert.match(text, /期限已过.*归还账本/);
  assert.doesNotMatch(text, /失效引文/);
  assert.ok(countTokens(text) <= countTokens(previous));
  t.diagnostic(`渲染查询：${calls} → ${prepare.mock.callCount()}`);
});
