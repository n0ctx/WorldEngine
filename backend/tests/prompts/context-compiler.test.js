import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestSandbox, freshImport } from '../helpers/test-env.js';
import { insertWorld, insertCharacter, insertSession, insertMessage, insertWorldEntry, insertWorldStateField, insertWorldStateValue } from '../helpers/fixtures.js';
import { countContextTokens } from '../../utils/token-counter.js';

const sandbox = createTestSandbox('context-compiler', {
  llm: { provider: 'llamacpp', model: 'offline', base_url: 'http://127.0.0.1:1' },
  short_term_token_budget: 1000,
});
sandbox.setEnv();
after(() => sandbox.cleanup());
const { buildPrompt, buildWritingPrompt } = await freshImport('backend/prompts/assembler.js');
const { db } = sandbox;
const { budgetTurn } = await freshImport('backend/prompts/turn-budget.js');

for (const mode of ['chat', 'writing']) {
  test(`${mode} 相关事项比原文短也不能使超窗请求反而变贵`, () => {
    const messages = [{ role: 'system', content: '设定' }, { role: 'user', content: '账本呢？' }];
    const options = {
      mode, cachedContent: '设定', maxTokens: 100, contextLimit: 600, protectedUsers: 1,
      sections: [{ kind: 'story', text: '账本'.repeat(200), baseline: '背景'.repeat(400) }],
    };
    const result = budgetTurn(messages, options);
    assert.equal(result.inputTokens, countContextTokens(messages));
    assert.equal(result.turnContext, '');
  });
}

for (const mode of ['chat', 'writing']) {
  test(`${mode} 超窗时用远期过场换回当前事实和指定日记，不追加 token 或模型请求`, async t => {
    const requests = t.mock.method(globalThis, 'fetch', async () => Response.json({ default_generation_settings: { n_ctx: 4096 } }));
    const world = insertWorld(db, { max_tokens: 256 });
    const character = mode === 'chat' ? insertCharacter(db, world.id, { system_prompt: '你是掌柜，不知道密信内容。' }) : null;
    const { id } = insertSession(db, { world_id: world.id, mode, character_id: character?.id });
    const build = character ? buildPrompt : buildWritingPrompt;
    for (let i = 1; i <= 6; i++) {
      insertMessage(db, id, { role: 'user', created_at: i * 2, content: `经过第${i}座桥` });
      insertMessage(db, id, { role: 'assistant', created_at: i * 2 + 1, content: `桥${i}：${'流水静静淌过桥下。'.repeat(19)}` });
    }
    const input = character ? '我递上当票，等他开口。' : '从掌柜视角写他收到当票的反应。';
    insertMessage(db, id, { role: 'user', created_at: 20, content: input });
    const base = await build(id);
    assert.match(JSON.stringify(base.messages), /第1座桥/);
    insertWorldStateField(db, world.id, { field_key: 'pledge', label: '当票' });
    insertWorldStateValue(db, world.id, { field_key: 'pledge', default_value_json: '"已过赎期"' });
    insertWorldEntry(db, world.id, { trigger_type: 'keyword', keywords: ['当票'], title: '旧账', content: '背景'.repeat(6000) });
    const rule = insertWorldEntry(db, world.id, {
      trigger_type: 'keyword', keywords: ['当票'], title: '暗号', content: '掌柜只认红印。', sort_order: 2,
    });
    const diaryInjection = '掌柜曾答应替我保管戒指。';
    const result = await build(id, { diaryInjection });
    const last = result.messages.at(-1).content;
    assert.match(last, /已过赎期/);
    assert.ok(last.includes(diaryInjection));
    assert.ok(last.includes(input));
    assert.ok(last.startsWith(result.turnContext));
    assert.doesNotMatch(last, /旧账/);
    assert.match(last, /掌柜只认红印/);
    assert.deepEqual(result.activatedEntries.map(e => e.id), [rule.id]);
    assert.equal(result.cacheableSystem, base.cacheableSystem);
    assert.ok(countContextTokens(result.messages) <= countContextTokens(base.messages));
    assert.deepEqual(result.messages.slice(-5, -1), base.messages.slice(-5, -1));
    assert.ok(requests.mock.calls.every(c => String(c.arguments[0]).endsWith('/props')));
  });
}
