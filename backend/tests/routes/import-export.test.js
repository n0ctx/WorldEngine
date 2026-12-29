import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { createRouteTestContext } from '../helpers/http.js';
import {
  insertCharacter,
  insertCharacterStateField,
  insertCharacterStateValue,
  insertPersona,
  insertRegexRule,
  insertWorld,
  insertWorldEntry,
} from '../helpers/fixtures.js';

const ctx = createRouteTestContext('import-export-route-suite');

after(() => ctx.close());

test('回滚有文件未恢复时明确警告，继续清理其他文件且不泄漏路径', async (t) => {
  const { db, configPath, uploadsDir } = ctx.sandbox;
  const original = await (await ctx.request('/api/migration/export')).json();
  const chat = original.global_settings.chat;
  chat.config.global_system_prompt = '新提示';
  const world = { format: 'worldengine-world-v1', world: { name: '待撤销', cover_base64: 'YWJj', cover_mime: 'image/png' } };
  db.exec(`CREATE TABLE deferred_failure (ref TEXT REFERENCES worlds(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TRIGGER fail_restore AFTER INSERT ON worlds BEGIN INSERT INTO deferred_failure VALUES ('missing'); END;`);
  const previous = fs.readFileSync(configPath);
  const rename = fs.renameSync;
  const remove = fs.rmSync;
  let writes = 0;
  const removed = [];
  t.after(() => {
    db.exec('DROP TRIGGER fail_restore; DROP TABLE deferred_failure');
    fs.writeFileSync(configPath, previous);
    for (const file of removed) remove(file, { force: true });
  });
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === configPath && ++writes === 2) throw new Error(configPath);
    return rename(from, to);
  });
  t.mock.method(fs, 'rmSync', (file, opts) => {
    if (file.startsWith(uploadsDir) && removed.push(file) === 1) throw new Error(file);
    return remove(file, opts);
  });
  const res = await ctx.request('/api/migration/import', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...original, worlds: [world, world] }),
  });
  assert.equal(res.status, 500);
  assert.equal(writes, 2);
  assert.equal(removed.length, 2);
  assert.equal(fs.existsSync(removed[1]), false);
  assert.deepEqual(await res.json(), { error: '部分文件未恢复，请先检查配置和图片再重试。' });
});

test('角色导出与导入路由会过滤未知状态字段', async () => {

  const sourceWorld = insertWorld(ctx.sandbox.db, { name: '源世界' });
  const targetWorld = insertWorld(ctx.sandbox.db, { name: '目标世界' });
  insertPersona(ctx.sandbox.db, sourceWorld.id, { name: '旅者' });
  insertCharacterStateField(ctx.sandbox.db, sourceWorld.id, { field_key: 'mood', label: '心情' });
  insertCharacterStateField(ctx.sandbox.db, targetWorld.id, { field_key: 'mood', label: '心情' });
  const character = insertCharacter(ctx.sandbox.db, sourceWorld.id, { name: '阿塔', first_message: '你好' });
  insertCharacterStateValue(ctx.sandbox.db, character.id, { field_key: 'mood', default_value_json: '"平静"' });
  insertCharacterStateValue(ctx.sandbox.db, character.id, { field_key: 'unknown', default_value_json: '"忽略"' });

  let res = await ctx.request(`/api/characters/${character.id}/export`);
  assert.equal(res.status, 200);
  const exported = await res.json();

  assert.equal(exported.character.name, '阿塔');
  assert.deepEqual(exported.prompt_entries, []);
  assert.equal(exported.character_state_values.length, 2);

  res = await ctx.request(`/api/worlds/${targetWorld.id}/import-character`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(exported),
  });
  assert.equal(res.status, 201);
  const imported = await res.json();

  const importedValues = ctx.sandbox.db.prepare(
    'SELECT field_key, default_value_json FROM character_state_values WHERE character_id = ? ORDER BY field_key ASC',
  ).all(imported.id);

  assert.deepEqual(importedValues, [{ field_key: 'mood', default_value_json: '"平静"' }]);
});

test('玩家导出与导入路由会使用独立玩家卡格式并过滤未知状态字段', async () => {
  const sourceWorld = insertWorld(ctx.sandbox.db, { name: '源世界-玩家路由' });
  const targetWorld = insertWorld(ctx.sandbox.db, { name: '目标世界-玩家路由' });
  const persona = insertPersona(ctx.sandbox.db, sourceWorld.id, {
    name: '星旅者',
    description: '背着风琴箱的人',
    system_prompt: '谨慎而敏锐',
  });
  ctx.sandbox.db.prepare('UPDATE worlds SET active_persona_id = ? WHERE id = ?').run(persona.id, sourceWorld.id);
  ctx.sandbox.db.prepare(`
    INSERT INTO persona_state_fields (id, world_id, field_key, label, type, description, default_value, update_mode, allow_empty, update_instruction, sort_order, created_at, updated_at)
    VALUES ('psf-source', ?, 'focus', '专注', 'text', '', NULL, 'manual', 1, '', 0, 1, 1)
  `).run(sourceWorld.id);
  ctx.sandbox.db.prepare(`
    INSERT INTO persona_state_fields (id, world_id, field_key, label, type, description, default_value, update_mode, allow_empty, update_instruction, sort_order, created_at, updated_at)
    VALUES ('psf-target', ?, 'focus', '专注', 'text', '', NULL, 'manual', 1, '', 0, 1, 1)
  `).run(targetWorld.id);
  ctx.sandbox.db.prepare(`
    INSERT INTO persona_state_values (id, persona_id, world_id, field_key, default_value_json, runtime_value_json, updated_at)
    VALUES ('psv-1', ?, ?, 'focus', '"凝神"', NULL, 1)
  `).run(persona.id, sourceWorld.id);

  let res = await ctx.request(`/api/worlds/${sourceWorld.id}/persona/export`);
  assert.equal(res.status, 200);
  const exported = await res.json();

  assert.equal(exported.format, 'worldengine-persona-v1');
  assert.equal(exported.persona.name, '星旅者');
  assert.equal(exported.persona_state_values.length, 1);

  exported.persona_state_values.push({ field_key: 'unknown', value_json: '"忽略"' });
  res = await ctx.request(`/api/worlds/${targetWorld.id}/import-persona`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(exported),
  });
  assert.equal(res.status, 201);
  const imported = await res.json();

  const importedValues = ctx.sandbox.db.prepare(
    'SELECT field_key, default_value_json FROM persona_state_values WHERE persona_id = ? ORDER BY field_key ASC',
  ).all(imported.id);
  assert.deepEqual(importedValues, [{ field_key: 'focus', default_value_json: '"凝神"' }]);
});

test('按 personaId 导出会返回指定玩家，而不是 world 的 active 玩家', async () => {
  const world = insertWorld(ctx.sandbox.db, { name: '精确导出世界' });
  const activePersona = insertPersona(ctx.sandbox.db, world.id, {
    name: '当前激活',
    description: 'active',
    system_prompt: 'active prompt',
  });
  const targetPersona = insertPersona(ctx.sandbox.db, world.id, {
    name: '非激活目标',
    description: 'target',
    system_prompt: 'target prompt',
  });
  ctx.sandbox.db.prepare('UPDATE worlds SET active_persona_id = ? WHERE id = ?').run(activePersona.id, world.id);

  const res = await ctx.request(`/api/personas/${targetPersona.id}/export`);
  assert.equal(res.status, 200);
  const exported = await res.json();

  assert.equal(exported.persona.name, '非激活目标');
  assert.equal(exported.persona.description, 'target');
});

test('全局设置导出导入会按 mode 替换资源并更新 config', async () => {
  ctx.sandbox.writeConfig({
    ...ctx.sandbox.readConfig(),
    global_system_prompt: '旧系统提示',
    memory_expansion_enabled: true,
    writing: {
      ...ctx.sandbox.readConfig().writing,
      global_system_prompt: '旧写作系统',
      llm: { model: 'old-model', temperature: 0.3, max_tokens: 222 },
    },
  });

  insertWorldEntry(ctx.sandbox.db, insertWorld(ctx.sandbox.db).id, { title: '不相关', content: '保留' });
  insertRegexRule(ctx.sandbox.db, {
    name: 'chat-rule',
    pattern: '旧',
    replacement: '新',
    scope: 'display_only',
    mode: 'chat',
    world_id: null,
  });

  let res = await ctx.request('/api/global-settings/export?mode=chat');
  assert.equal(res.status, 200);
  const exported = await res.json();
  assert.equal(exported.mode, 'chat');
  assert.equal(exported.global_prompt_entries, undefined);

  res = await ctx.request('/api/global-settings/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format: 'worldengine-global-settings-v1',
      mode: 'writing',
      custom_css_snippets: [
        { name: '纸张', content: '.paper { color: red; }', enabled: true, sort_order: 0 },
      ],
      regex_rules: [
        { name: '换词', pattern: 'foo', replacement: 'bar', scope: 'prompt_only', enabled: true, sort_order: 1 },
      ],
      writing: {
        global_system_prompt: '新的写作系统',
        short_term_token_budget: 6000,
        llm: { model: 'writer-model', temperature: 0.9, max_tokens: 666 },
      },
    }),
  });
  assert.equal(res.status, 200);

  const saved = ctx.sandbox.readConfig();
  assert.equal(saved.writing.global_system_prompt, '新的写作系统');
  assert.equal(saved.writing.short_term_token_budget, 6000);
  assert.equal(saved.writing.llm.model, 'writer-model');
});

test('导入角色卡时非法格式返回 400 且不污染目标世界', async () => {
  const targetWorld = insertWorld(ctx.sandbox.db, { name: '目标世界-非法导入' });

  const beforeCount = ctx.sandbox.db.prepare('SELECT COUNT(*) AS c FROM characters WHERE world_id = ?').get(targetWorld.id).c;
  const res = await ctx.request(`/api/worlds/${targetWorld.id}/import-character`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'bad-format', character: { name: '坏卡' } }),
  });

  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /不支持的角色卡格式/);

  const afterCount = ctx.sandbox.db.prepare('SELECT COUNT(*) AS c FROM characters WHERE world_id = ?').get(targetWorld.id).c;
  assert.equal(afterCount, beforeCount);
});

test('导入角色卡时缺少必填字段返回 400 且不创建角色', async () => {
  const targetWorld = insertWorld(ctx.sandbox.db, { name: '目标世界-缺字段' });

  const res = await ctx.request(`/api/worlds/${targetWorld.id}/import-character`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format: 'worldengine-character-v1',
      character: {},
      prompt_entries: [],
      character_state_values: [],
    }),
  });

  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /character\.name/);
  const count = ctx.sandbox.db.prepare('SELECT COUNT(*) AS c FROM characters WHERE world_id = ?').get(targetWorld.id).c;
  assert.equal(count, 0);
});

test('导入玩家卡时非法格式返回 400 且不创建玩家', async () => {
  const targetWorld = insertWorld(ctx.sandbox.db, { name: '目标世界-玩家非法导入' });

  const beforeCount = ctx.sandbox.db.prepare('SELECT COUNT(*) AS c FROM personas WHERE world_id = ?').get(targetWorld.id).c;
  const res = await ctx.request(`/api/worlds/${targetWorld.id}/import-persona`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'bad-persona-format', persona: { name: '坏玩家' } }),
  });

  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /不支持的玩家卡格式|不支持的角色卡格式/);
  const afterCount = ctx.sandbox.db.prepare('SELECT COUNT(*) AS c FROM personas WHERE world_id = ?').get(targetWorld.id).c;
  assert.equal(afterCount, beforeCount);
});

test('导入世界卡时未知字段会被忽略而合法字段正常导入', async () => {
  const res = await ctx.request('/api/worlds/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format: 'worldengine-world-v1',
      world: { name: '未知字段世界', unknown_key: 'ignored' },
      prompt_entries: [],
      world_state_fields: [],
      character_state_fields: [],
      persona_state_fields: [],
      world_state_values: [],
      persona_state_values: [],
      characters: [],
      extra_payload: { hello: 'world' },
    }),
  });

  assert.equal(res.status, 201);
  const world = await res.json();
  const row = ctx.sandbox.db.prepare('SELECT name FROM worlds WHERE id = ?').get(world.id);
  assert.deepEqual(row, { name: '未知字段世界' });
});

test('导入世界卡时缺少必填字段返回 400 且不创建世界', async () => {
  const beforeCount = ctx.sandbox.db.prepare('SELECT COUNT(*) AS c FROM worlds').get().c;

  const res = await ctx.request('/api/worlds/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format: 'worldengine-world-v1',
      world: {},
      prompt_entries: [],
      world_state_fields: [],
      character_state_fields: [],
      persona_state_fields: [],
      world_state_values: [],
      persona_state_values: [],
      characters: [],
    }),
  });

  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /world\.name/);
  const afterCount = ctx.sandbox.db.prepare('SELECT COUNT(*) AS c FROM worlds').get().c;
  assert.equal(afterCount, beforeCount);
});

test('导入世界卡时角色状态字段非法导致事务回滚，不保留半成品世界', async () => {
  const beforeCount = ctx.sandbox.db.prepare('SELECT COUNT(*) AS c FROM worlds').get().c;

  const res = await ctx.request('/api/worlds/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format: 'worldengine-world-v1',
      world: { name: '冲突世界' },
      prompt_entries: [],
      world_state_fields: [],
      character_state_fields: [],
      persona_state_fields: [],
      world_state_values: [],
      persona_state_values: [],
      characters: [
        {
          name: '同名角色',
          prompt_entries: [],
          character_state_values: [{ field_key: 'mood', value_json: '"平静"' }],
        },
      ],
    }),
  });

  assert.equal(res.status, 201);
  const world = await res.json();
  const afterCount = ctx.sandbox.db.prepare('SELECT COUNT(*) AS c FROM worlds').get().c;
  assert.equal(afterCount, beforeCount + 1);
  const importedValues = ctx.sandbox.db.prepare(
    `SELECT COUNT(*) AS c
     FROM character_state_values csv
     JOIN characters c ON c.id = csv.character_id
     WHERE c.world_id = ?`,
  ).get(world.id).c;
  assert.equal(importedValues, 0);
});

test('全局设置导入非法包返回 400', async () => {
  const res = await ctx.request('/api/global-settings/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'bad-global-package' }),
  });

  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: '全局设置文件格式不正确' });
});

test('全局设置导入 writing mode 只替换 writing 资源，不影响 chat 资源', async () => {
  insertRegexRule(ctx.sandbox.db, { name: 'chat-css', pattern: 'a', replacement: 'b', scope: 'display_only', mode: 'chat', world_id: null });
  insertRegexRule(ctx.sandbox.db, { name: 'old-writing-rule', pattern: 'x', replacement: 'y', scope: 'display_only', mode: 'writing', world_id: null });

  const res = await ctx.request('/api/global-settings/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format: 'worldengine-global-settings-v1',
      mode: 'writing',
      custom_css_snippets: [],
      regex_rules: [{ name: 'new-writing-rule', pattern: 'p', replacement: 'q', scope: 'display_only', enabled: true }],
      writing: { global_system_prompt: '写作新系统' },
    }),
  });

  assert.equal(res.status, 200);
  const rules = ctx.sandbox.db.prepare(
    'SELECT name, mode FROM regex_rules WHERE world_id IS NULL ORDER BY mode ASC, name ASC',
  ).all();
  assert.ok(rules.some((r) => r.name === 'chat-css' && r.mode === 'chat'));
  assert.ok(rules.some((r) => r.name === 'new-writing-rule' && r.mode === 'writing'));
  assert.ok(!rules.some((r) => r.name === 'old-writing-rule' && r.mode === 'writing'));
});

test('全局设置导入非法 regex scope 时会跳过坏规则并保留好规则', async () => {
  const res = await ctx.request('/api/global-settings/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format: 'worldengine-global-settings-v1',
      mode: 'chat',
      custom_css_snippets: [],
      regex_rules: [
        { name: 'good', pattern: 'a', replacement: 'b', scope: 'display_only' },
        { name: 'bad', pattern: 'x', replacement: 'y', scope: 'invalid_scope' },
      ],
      config: { global_system_prompt: '新的 chat 系统' },
    }),
  });

  assert.equal(res.status, 200);
  const rows = ctx.sandbox.db.prepare(
    'SELECT name, scope FROM regex_rules WHERE world_id IS NULL AND mode = ? ORDER BY name ASC',
  ).all('chat');
  assert.deepEqual(rows, [{ name: 'good', scope: 'display_only' }]);
});
