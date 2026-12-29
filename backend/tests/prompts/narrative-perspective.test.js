import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestSandbox, freshImport } from '../helpers/test-env.js';
import { insertCharacter, insertMessage, insertPersona, insertSession, insertWorld } from '../helpers/fixtures.js';
import { countTokens } from '../../utils/token-counter.js';

const sandbox = createTestSandbox('narrative-perspective');
sandbox.setEnv();
after(() => sandbox.cleanup());
const { db } = sandbox;
const { buildPrompt, buildWritingPrompt } = await freshImport('backend/prompts/assembler.js');
const { renderExpandedSection, CONTEXT_GUIDES } = await freshImport('backend/prompts/segments.js');
const { resolveSpeakers } = await freshImport('backend/memory/speakers.js');
const { resolveCurrentRound } = await freshImport('backend/memory/state-update-context.js');
const { __testables } = await freshImport('backend/memory/combined-state-updater.js');
const { applyTemplateVars } = await freshImport('backend/utils/template-vars.js');
const { loadBackendPrompt } = await freshImport('backend/prompts/prompt-loader.js');

const request = '第三章再揭露来信人的身份。此处只写她拆信。';
const prose = '雨住了。她沿折痕，慢慢撕开信封。';
const pair = [{ role: 'user', content: request, id: 'u1' }, { role: 'assistant', content: prose, id: 'a1' }];

test('世界切换玩家卡后，写作仍沿用故事线绑定的人设和索引称呼；对话跟随当前卡', async () => {
  const world = insertWorld(db);
  const bound = insertPersona(db, world.id, { name: '沈宁', system_prompt: '尚未拆信' });
  const other = insertPersona(db, world.id, { name: '闻舟', system_prompt: '知道凶手' });
  db.prepare('UPDATE worlds SET active_persona_id = ? WHERE id = ?').run(other.id, world.id);
  const session = insertSession(db, { mode: 'writing', world_id: world.id, persona_id: bound.id });
  insertMessage(db, session.id, { role: 'user', content: request });
  const output = await buildWritingPrompt(session.id);
  assert.match(output.cacheableSystem, /沈宁[\s\S]*尚未拆信/);
  assert.doesNotMatch(JSON.stringify(output.messages), /闻舟|知道凶手/);
  assert.match(resolveSpeakers(session).namingRule, /沈宁/);
  const character = insertCharacter(db, world.id);
  const chat = insertSession(db, { character_id: character.id });
  insertMessage(db, chat.id, { content: '你好' });
  assert.match((await buildPrompt(chat.id)).cacheableSystem, /闻舟/);
});

test('写作召回分别标注要求和正文，不能把旧要求变成角色台词或展开原文里的模板字样', () => {
  const units = [{ messages: [{ created_at: 1 }], prompt: [pair[0], { ...pair[1], content: prose + '{{user}}' }] }];
  const tv = text => applyTemplateVars(text, { user: '沈宁', world: '旧港', char: null });
  const { text, hitRounds } = renderExpandedSection([1], units, tv, 'writing');
  assert.deepEqual(hitRounds, [1]);
  assert.ok(text.includes(`要求：${request}`));
  assert.ok(text.includes(`正文：${prose}{{user}}`));
  assert.doesNotMatch(text, /沈宁：|\{\{char\}\}：/);
});

test('写作只用本轮正文核验事项，玩家扮演仍允许发言作证；状态追踪不将正文冒充第一个人物', () => {
  assert.deepEqual(resolveCurrentRound(pair, 'writing').evidenceMessageIds, ['a1']);
  assert.deepEqual(resolveCurrentRound(pair, 'chat').evidenceMessageIds, ['u1', 'a1']);
  const dialogue = __testables.buildStateDialogue(pair, '闻舟', true);
  assert.match(dialogue, /要求［message_id=u1］/);
  assert.match(dialogue, /正文［message_id=a1］/);
  assert.doesNotMatch(dialogue, /闻舟［/);
});

test('角色认知、叙述视角和文风约束在缓存前缀内，不扩大内置指令', () => {
  assert.match(CONTEXT_GUIDES.chat, /误解/);
  assert.match(CONTEXT_GUIDES.writing, /视角/);
  assert.match(CONTEXT_GUIDES.writing, /文风/);
  for (const [name, ceiling] of Object.entries({
    'context-guide-chat': 211, 'context-guide-writing': 200, 'memory-turn-summary': 349,
    'context-compress-system': 1074, 'state-update': 3258,
  })) assert.ok(countTokens(loadBackendPrompt(`${name}.md`)) <= ceiling, name);
});
