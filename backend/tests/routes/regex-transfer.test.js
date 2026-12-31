import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createRouteTestContext } from '../helpers/http.js';
import { insertRegexRule, insertWorld } from '../helpers/fixtures.js';

const ctx = createRouteTestContext('regex-transfer');
const { applyRules } = await import('../../utils/regex-runner.js');
after(() => ctx.close());

function post(path, data) {
  return ctx.request('/api/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
}

async function addRule(rule) {
  const response = await post('regex-rules', { name: rule.pattern, scope: 'ai_output', ...rule });
  assert.equal(response.status, 201);
}

test('导入全局设置不改变正则替换结果，空 flags 只替换一次，旧文件仍默认 g', async () => {
  await addRule({ pattern: 'fox', replacement: '狼', flags: 'gi' });
  await addRule({ pattern: '狼', replacement: '羊', flags: '' });
  const run = () => applyRules('Fox FOX fox', 'ai_output', null);
  assert.equal(run(), '羊 狼 狼');
  const data = await (await ctx.request('/api/global-settings/export')).json();
  assert.equal((await post('global-settings/import', data)).status, 200);
  assert.equal(run(), '羊 狼 狼');

  for (const rule of data.regex_rules) delete rule.flags;
  assert.equal((await post('global-settings/import', data)).status, 200);
  assert.equal(run(), 'Fox FOX 羊');
});

test('迁移保留世界正则与全局正则的执行顺序，新规则只归新世界', async () => {
  const world = insertWorld(ctx.sandbox.db, { name: '海岛' });
  // 批量写入可能让同组规则有相同的排序号、创建时间。
  const base = { scope: 'ai_output', sort_order: 10, created_at: 12345 };
  insertRegexRule(ctx.sandbox.db, { ...base, pattern: 'sea', replacement: 'wave', flags: 'i', world_id: world.id });
  insertRegexRule(ctx.sandbox.db, { ...base, pattern: 'wave', replacement: '浪', mode: 'writing' });
  const run = (id, mode) => applyRules('SEA sea', 'ai_output', id, mode);
  assert.equal(run(world.id, 'writing'), '浪 sea');
  const data = await (await ctx.request('/api/migration/export?checkImport=1')).json();
  assert.equal(data.import_warning, undefined);
  const response = await post('migration/import', data);
  assert.equal(response.status, 200);
  const { worlds: [copy] } = await response.json();
  assert.notEqual(copy.id, world.id);
  assert.equal(run(copy.id, 'writing'), '浪 sea');
  assert.equal(run(copy.id, 'chat'), 'wave sea');
  assert.equal(run(null, 'writing'), 'SEA sea');
  assert.equal(run(world.id, 'writing'), '浪 sea');
});

test('同毫秒先建全局规则时，导入设置或迁移包均不能改变原世界和副本的执行顺序', async () => {
  const db = ctx.sandbox.db;
  const world = insertWorld(db, { name: '同毫秒' });
  const base = { scope: 'prompt_only', created_at: 99, sort_order: 3 };
  insertRegexRule(db, { ...base, pattern: 'one', replacement: 'two' });
  insertRegexRule(db, { ...base, pattern: 'two', replacement: 'three', world_id: world.id });
  insertRegexRule(db, { ...base, pattern: 'three', replacement: 'four' });
  const run = (id) => applyRules('one', 'prompt_only', id);
  assert.equal(run(world.id), 'four');
  const data = await (await ctx.request('/api/migration/export')).json();
  const settings = await (await ctx.request('/api/global-settings/export')).json();
  assert.equal((await post('global-settings/import', settings)).status, 200);
  const afterSettings = run(world.id);
  const migration = await post('migration/import', data);
  assert.equal(migration.status, 200);
  const copy = (await migration.json()).worlds.find(({ name }) => name === world.name);
  assert.deepEqual([afterSettings, run(world.id), run(copy.id)], ['four', 'four', 'four']);
});

test('迁移后将原规则改为全局，再恢复全局设置仍按原顺序执行', async () => {
  const world = insertWorld(ctx.sandbox.db, { name: '移到全局' });
  await addRule({ pattern: '甲', replacement: '乙', world_id: world.id });
  const data = await (await ctx.request('/api/migration/export')).json();
  const migration = await (await post('migration/import', data)).json();
  const copy = migration.worlds.find(({ name }) => name === world.name);
  const rules = await (await ctx.request('/api/regex-rules')).json();
  for (const [id, patch] of [[world.id, { world_id: null }], [copy.id, { pattern: '乙', replacement: '丙' }]]) {
    const rule = rules.find((row) => row.world_id === id);
    const response = await ctx.request('/api/regex-rules/' + rule.id, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
    });
    assert.equal(response.status, 200);
  }
  const run = () => applyRules('甲', 'ai_output', copy.id);
  assert.equal(run(), '丙');
  const chat = await (await ctx.request('/api/global-settings/export')).json();
  assert.equal((await post('global-settings/import', chat)).status, 200);
  assert.equal(run(), '丙');
});

test('全局规则不能接收世界归属或冲突的模式，拒绝时不清空当前设置', async () => {
  await addRule({ pattern: 'safe', replacement: '保留' });
  const data = await (await ctx.request('/api/global-settings/export')).json();
  const statuses = [];
  for (const patch of [{ world_id: 'local' }, { mode: 'writing' }, { mode: 'x' }, { mode: null }]) {
    const rule = data.regex_rules.find((item) => item.pattern === 'safe');
    const section = { ...data, regex_rules: [{ ...rule, ...patch }] };
    statuses.push((await post('global-settings/import', section)).status);
    statuses.push((await post('migration/import', {
      format: 'worldengine-migration-v1', global_settings: { chat: section },
    })).status);
  }
  const current = await (await ctx.request('/api/global-settings/export')).json();
  assert.deepEqual(current.regex_rules, data.regex_rules);
  assert.deepEqual(statuses, Array(8).fill(400));
});

test('只有写作设置的残缺文件和显式 null 列表不能清空对话设置', async () => {
  await addRule({ pattern: 'keep-this', replacement: '保留' });
  const chat = await (await ctx.request('/api/global-settings/export')).json();
  const writing = await (await ctx.request('/api/global-settings/export?mode=writing')).json();
  delete writing.mode;
  writing.regex_rules = [];
  const statuses = [];
  for (const data of [
    writing, { ...chat, regex_rules: null }, { ...chat, custom_css_snippets: null },
    { ...chat, custom_css_snippets: [{ name: '写作样式', mode: 'writing', content: 'p {}' }] },
  ]) {
    statuses.push((await post('global-settings/import', data)).status);
  }
  assert.deepEqual(statuses, [400, 400, 400, 400]);
  const current = await (await ctx.request('/api/global-settings/export')).json();
  assert.deepEqual(current.regex_rules, chat.regex_rules);
  assert.deepEqual(current.custom_css_snippets, chat.custom_css_snippets);
});

test('显式的未知设置模式不能覆盖对话规则或提示词', async () => {
  await addRule({ pattern: 'keep', replacement: '保留' });
  const original = await (await ctx.request('/api/global-settings/export')).json();
  const results = [];
  for (const mode of ['write', null, false, 0, '', ['writing']]) {
    const response = await post('global-settings/import', {
      ...original, mode, regex_rules: [], config: { global_system_prompt: '不该覆盖' },
    });
    results.push(response.status);
  }
  const current = await (await ctx.request('/api/global-settings/export')).json();
  assert.deepEqual(current.regex_rules, original.regex_rules);
  assert.deepEqual(current.config, original.config);
  assert.deepEqual(results, Array(6).fill(400));
});

test('旧世界规则不按模式区分，迁移后在两种模式仍可用', async () => {
  const world = insertWorld(ctx.sandbox.db, { name: '旧世界' });
  await addRule({ pattern: '潮', replacement: '汐', world_id: world.id, mode: 'all' });
  const data = await (await ctx.request('/api/migration/export?checkImport=1')).json();
  assert.equal(data.import_warning, undefined);
  const response = await post('migration/import', data);
  assert.equal(response.status, 200);
  const copy = (await response.json()).worlds.find(({ name }) => name === world.name);
  for (const mode of ['chat', 'writing']) {
    assert.equal(applyRules('潮', 'ai_output', copy.id, mode), '汐');
  }
});
