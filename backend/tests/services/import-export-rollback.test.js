import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createTestSandbox, freshImport, writeUploadFile } from '../helpers/test-env.js';
import { insertWorld } from '../helpers/fixtures.js';

const sandbox = createTestSandbox('import-export-rollback', { global_system_prompt: '原设置' });
sandbox.setEnv();
const { exportMigration, importMigration, importWorld, importGlobalSettings } = await freshImport('backend/services/import-export.js');
after(() => sandbox.cleanup());

const { db, configPath, uploadsDir } = sandbox;
const avatars = path.join(uploadsDir, 'avatars');
writeUploadFile(sandbox, 'avatars/existing.png', '原图');
insertWorld(db, { name: '原世界', cover_path: 'avatars/existing.png' });
const migration = exportMigration();
const { chat, writing } = migration.global_settings;
chat.config.global_system_prompt = '新设置';
chat.custom_css_snippets = [{ name: '新样式', content: 'body {}' }];
writing.writing.global_system_prompt = '新写作设置';
writing.regex_rules = [{ name: '新规则', pattern: 'abc' }];
const [world] = migration.worlds;
world.world = { name: '新世界', cover_base64: 'YWJj', cover_mime: 'image/png' };
const avatar = { avatar_base64: 'YWJj', avatar_mime: 'image/png' };
world.personas = [{ name: '玩家', ...avatar }];
world.characters = [{ name: '角色', ...avatar }];
const duplicate = { field_key: 'duplicate', label: '重复', type: 'text' };
const broken = { ...world, world_state_fields: [duplicate, duplicate] };

function snapshot() {
  const exported = exportMigration();
  delete exported.exported_at;
  for (const settings of Object.values(exported.global_settings)) delete settings.exported_at;
  return {
    exported,
    config: fs.readFileSync(configPath, 'utf8'),
    temporary: fs.readdirSync(sandbox.root).filter((name) => name.endsWith('.tmp')),
    images: fs.readdirSync(avatars).sort().map((name) => [name, fs.readFileSync(path.join(avatars, name), 'base64')]),
  };
}

const before = snapshot();

test('迁移最后一个世界校验失败时保留原设置、世界和图片', () => {
  assert.throws(() => importMigration({ ...migration, worlds: [world, {}] }), /不支持的世界卡格式/);
  assert.deepEqual(snapshot(), before);
});

test('迁移最后一个世界插入失败时撤销前面的世界、图片和全局设置', () => {
  assert.throws(() => importMigration({ ...migration, worlds: [world, broken] }), /UNIQUE constraint/);
  assert.deepEqual(snapshot(), before);
});

test('单独导入世界失败时只删除本次创建的图片', () => {
  assert.throws(() => importWorld(broken), /UNIQUE constraint/);
  assert.deepEqual(snapshot(), before);
});

test('封面重名时不覆盖或删除旧文件', (t) => {
  t.mock.method(crypto, 'randomUUID', () => 'existing');
  assert.throws(() => importWorld(world), /EEXIST/);
  assert.deepEqual(snapshot(), before);
});

test('无硬链接：记录目标身份时写清单失败，撤销空图片且不改配置', t => {
  t.mock.method(fs, 'linkSync', () => { throw Object.assign(new Error('no links'), { code: 'ENOTSUP' }); });
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to.endsWith('.import-pending') && JSON.parse(fs.readFileSync(from)).images[0].dev) {
      throw new Error('记录身份失败');
    }
    return rename(from, to);
  });
  assert.throws(() => importWorld(world), /记录身份失败/);
  assert.deepEqual(snapshot(), before);
});

test('无硬链接时同名同内容的封面仍然保留，导入不写数据库', (t) => {
  t.mock.method(fs, 'linkSync', () => { throw Object.assign(new Error('no links'), { code: 'ENOTSUP' }); });
  t.mock.method(crypto, 'randomUUID', () => 'existing');
  const duplicateCover = { ...world, world: { ...world.world, cover_base64: Buffer.from('原图').toString('base64') } };
  assert.throws(() => importWorld(duplicateCover), /EEXIST/);
  assert.deepEqual(snapshot(), before);
});

test('单独导入全局设置和迁移遇到配置写入失败，保留数据库、图片和旧配置', (t) => {
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === configPath) throw new Error('配置写入失败');
    return rename(from, to);
  });
  assert.throws(() => importGlobalSettings(chat), /配置写入失败/);
  assert.deepEqual(snapshot(), before);
  assert.throws(() => importMigration(migration), /配置写入失败/);
  assert.deepEqual(snapshot(), before);
});

test('迁移槽位和显式模式冲突时，在写入前拒绝整个文件', (t) => {
  const open = t.mock.method(fs, 'openSync');
  for (const [slot, mode] of [['chat', 'writing'], ['writing', 'chat']]) {
    const global_settings = { chat, writing, [slot]: { ...migration.global_settings[slot], mode } };
    assert.throws(() => importMigration({ ...migration, global_settings }), /模式/);
  }
  assert.equal(open.mock.calls.some(({ arguments: [, flag] }) => flag === 'wx'), false);
  assert.deepEqual(snapshot(), before);
});

test('第二组设置无效时不保留第一组修改', () => {
  const invalid = { ...writing, writing: { llm: { provider: 'unknown-provider' } } };
  assert.throws(() => importMigration({ ...migration, global_settings: { chat, writing: invalid } }), /不支持的 provider/);
  assert.deepEqual(snapshot(), before);
});

test('提交失败时若外部改动了配置，不覆盖改动，保留备份并明确报告回滚不完整', (t) => {
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    rename(from, to);
    if (to === configPath) {
      const saved = JSON.parse(fs.readFileSync(to));
      fs.writeFileSync(to, JSON.stringify({ ...saved, global_post_prompt: 'external' }));
    }
  });
  db.exec(`CREATE TABLE reject_config (id TEXT REFERENCES worlds(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TRIGGER conflict AFTER INSERT ON worlds BEGIN INSERT INTO reject_config VALUES ('missing'); END;`);
  try {
    assert.throws(() => importMigration(migration), { code: 'IMPORT_ROLLBACK_INCOMPLETE' });
    const conflict = fs.readdirSync(sandbox.root).find(name => name.endsWith('.conflict'));
    assert.equal(fs.readFileSync(path.join(sandbox.root, conflict), 'utf8'), before.config);
    assert.equal(JSON.parse(fs.readFileSync(configPath)).global_post_prompt, 'external');
    assert.deepEqual(fs.readdirSync(avatars), ['existing.png']);
  } finally {
    db.exec('DROP TRIGGER conflict; DROP TABLE reject_config');
    fs.writeFileSync(configPath, before.config);
  }
});

test('SQLite 提交时延迟外键检查失败，恢复配置和图片；修复后重试只写一次', (t) => {
  db.exec(`
    CREATE TABLE deferred_import (world_id TEXT REFERENCES worlds(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TRIGGER reject_import AFTER INSERT ON worlds BEGIN
      INSERT INTO deferred_import VALUES ('missing');
    END;
  `);
  const rename = t.mock.method(fs, 'renameSync');
  const configWrites = () => rename.mock.calls.filter(({ arguments: [, to] }) => to === configPath).length;
  try {
    assert.throws(() => importMigration(migration), /FOREIGN KEY constraint/);
    assert.equal(configWrites(), 2); // 提交前写入，提交失败后恢复
    assert.deepEqual(snapshot(), before);
  } finally {
    db.exec('DROP TRIGGER reject_import; DROP TABLE deferred_import');
  }
  rename.mock.resetCalls();
  const result = importMigration(migration);
  assert.equal(configWrites(), 1);
  assert.deepEqual(result.global_settings, { chat: { ok: true, mode: 'chat' }, writing: { ok: true, mode: 'writing' } });
  assert.deepEqual(result.worlds, [{ id: result.worlds[0].id, name: '新世界' }]);
  const { exported, images } = snapshot();
  assert.equal(exported.worlds.length, 2);
  assert.equal(images.length, 4);
  assert.equal(exported.global_settings.chat.config.global_system_prompt, '新设置');
  assert.equal(exported.global_settings.writing.writing.global_system_prompt, '新写作设置');
  assert.equal(exported.global_settings.chat.custom_css_snippets[0].name, '新样式');
  assert.equal(exported.global_settings.writing.regex_rules[0].name, '新规则');
});

test('旧迁移缺少 mode 时按槽位分别导入；单独导入旧设置仍默认 chat', () => {
  const legacyChat = structuredClone(chat);
  const legacyWriting = structuredClone(writing);
  delete legacyChat.mode;
  delete legacyWriting.mode;
  legacyWriting.custom_css_snippets = [{ name: '写作样式', content: 'p {}' }];
  legacyWriting.writing.global_system_prompt = '旧卡写作提示词';
  assert.deepEqual(importGlobalSettings(legacyChat), { ok: true, mode: 'chat' });
  const result = importMigration({ format: migration.format, global_settings: { chat: legacyChat, writing: legacyWriting } });
  assert.equal(result.global_settings.writing.mode, 'writing');
  const settings = exportMigration().global_settings;
  assert.equal(settings.chat.custom_css_snippets[0].name, '新样式');
  assert.equal(settings.writing.custom_css_snippets[0].name, '写作样式');
  assert.equal(settings.writing.writing.global_system_prompt, '旧卡写作提示词');
});
