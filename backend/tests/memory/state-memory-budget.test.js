import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { countTokens } from '../../utils/token-counter.js';
import { createTestSandbox, freshImport } from '../helpers/test-env.js';
import { insertWorld, insertSession } from '../helpers/fixtures.js';

const sandbox = createTestSandbox('memory-state-memory-budget');
sandbox.setEnv();
after(() => sandbox.cleanup());

const {
  upsertEntity, upsertPresence, upsertProfileField, upsertRelation, upsertThread, upsertDynamicState,
  nextThreadSeq, nextRelationSeq, resolveThreadEvidence,
} = await freshImport('backend/db/queries/state-memory.js');
const { renderStoryState } = await freshImport('backend/memory/state-memory-render.js');
const { createMessage } = await freshImport('backend/db/queries/messages.js');

function crowdedScene() {
  const worldId = insertWorld(sandbox.db).id;
  const sessionId = insertSession(sandbox.db, { world_id: worldId }).id;
  const actor = 'e1';
  upsertEntity(sessionId, { entityId: actor, seq: 1, type: 'character', name: '林晚' }, 1);
  upsertPresence(sessionId, 1, [actor]);
  upsertProfileField(sessionId, actor, 'occupation', '"掌柜"', '', 1);
  upsertProfileField(sessionId, actor, 'speech_style', '["称客人为东家"]', '', 1);
  const background = '年少时在旧港学过珠算，后来渡江，在南街开了一间当铺。'.repeat(5);
  upsertProfileField(sessionId, actor, 'background', JSON.stringify([background]), '', 1);
  upsertProfileField(sessionId, actor, 'outfit', JSON.stringify(['银线绣花'.repeat(80)]), '', 1);
  const render = (userMessage, budget = 130) => renderStoryState(sessionId, {
    worldId, userMessage, lastAssistant: '林晚说要继续调查渡口的失踪案。', budget,
  });
  const thread = (content, extra = {}) => {
    const seq = nextThreadSeq(sessionId);
    upsertThread(sessionId, {
      threadId: `t-${seq}`, seq, kind: '承诺', participantsJson: JSON.stringify([actor]), content, openedRound: 1, ...extra,
    }, 1);
  };
  return { worldId, sessionId, actor, render, thread };
}

test('扮演：预算只够经历时，保留被追问的承诺、期限与核验引文，不被上一轮或超长事项挤掉', () => {
  const { sessionId, render, thread } = crowdedScene();
  const quote = '我保证在关门前把账本送还。';
  const message = createMessage({ session_id: sessionId, role: 'assistant', content: quote });
  thread('继续调查渡口的失踪案');
  thread(`交还账本前${'清点库房存货'.repeat(40)}`);
  thread('向东家归还账本', { deadline: '今晚', ...resolveThreadEvidence(sessionId, message.id, quote, [message.id]) });
  const cue = '（敲敲柜台）林晚，账本呢？';
  const previous = render('');
  assert.match(previous, /经历：/);
  assert.doesNotMatch(previous, /进行中/);
  const text = render(cue);
  assert.match(text, /身份：掌柜\n说话：称客人为东家/);
  assert.match(text, /进行中：［承诺］向东家归还账本.*期限 今晚，原文依据「我保证在关门前把账本送还。」/);
  assert.doesNotMatch(text, /失踪案|清点|经历：/);
  assert.ok(countTokens(text) <= countTokens(previous));
  assert.equal(render(cue), text);
  assert.equal(render(cue, 3000), render('', 3000));

  // 在可配置的最低预算下，较早的事项也能放下；同时命中对象与收件人的承诺应先入选。
  const atMinimum = render('那本账本是给东家的。你答应什么时候送还？', 500);
  assert.doesNotMatch(render('', 500), /向东家归还账本/);
  assert.match(atMinimum, /向东家归还账本.*原文依据/);
  assert.ok(countTokens(atMinimum) <= countTokens(render('', 500)));
});

test('替换长玩家名后，候选事项不能比原有档案花费更多', async () => {
  const { renderStoryStateSection } = await freshImport('backend/prompts/segments.js');
  const { worldId, sessionId, thread } = crowdedScene();
  thread('归还账本给' + '{{user}}'.repeat(12));
  const tv = text => text.replaceAll('{{user}}', '东家'.repeat(40));
  const section = userMessage => renderStoryStateSection(sessionId, { worldId, budget: 130, userMessage }, tv).text;
  assert.ok(countTokens(section('账本呢？')) <= countTokens(section('')));
});

test('短物名也能命中现状，未核验的引文不参与匹配或展示', () => {
  const { sessionId, actor, render, thread } = crowdedScene();
  upsertDynamicState(sessionId, actor, '随身物品', '密信已烧毁，只剩封蜡', 1);
  thread('去码头接人', { evidenceQuote: '把密信藏在袖子里' });
  const text = render('（摊开手）密信呢？');
  assert.match(text, /现状：随身物品=密信已烧毁，只剩封蜡/);
  assert.doesNotMatch(text, /接人|袖子/);
  assert.ok(countTokens(text) <= countTokens(render('')));
});

test('写作：作者指令不召回无关事项；具体后果能越过放不下的片段，提示词开销也不能突破旧上限', () => {
  const { sessionId, actor, render, thread } = crowdedScene();
  thread('继续等候证人的回答，不要重复前文的对白');
  thread(`查清黑名单的来历，${'逐户核对'.repeat(22)}`);
  upsertRelation(sessionId, {
    relationId: 'r-1', seq: nextRelationSeq(sessionId), subjectId: actor, predicate: '列入黑名单', objectValue: '北岸商会',
  }, 1);
  const instruction = '继续写下一章，保持节奏，描写人物的动作和对话，不要重复前文的对白。';
  const previous = render('');
  assert.equal(render(instruction), previous);
  const cue = `${instruction}写她发现自己还在黑名单上。`;
  const text = render(cue);
  assert.match(text, /关系：林晚 —列入黑名单→ 北岸商会/);
  assert.doesNotMatch(text, /进行中|可以推进一步/);
  assert.ok(countTokens(text) <= countTokens(previous));
  for (const budget of [0, 15, 80, 120, 130, 400, 430, 480, 500, 600]) {
    assert.ok(countTokens(render(cue, budget)) <= countTokens(render('', budget)), `预算 ${budget}`);
  }
});
