import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { insertCharacter, insertWorld } from '../helpers/fixtures.js';
import { createRouteTestContext } from '../helpers/http.js';
import { writeUploadFile } from '../helpers/test-env.js';

const ctx = createRouteTestContext('migration-export');
after(() => ctx.close());
const { db } = ctx.sandbox;
const world = insertWorld(db);
const avatar = 'avatars/character.png';
insertCharacter(db, world.id, { avatar_path: avatar });

async function exportChecked() {
  const response = await ctx.request('/api/migration/export?checkImport=1');
  assert.equal(response.status, 200);
  return response.json();
}

test('可导入的迁移包不带警告，原样回传即可恢复', async () => {
  writeUploadFile(ctx.sandbox, avatar, Buffer.alloc(4 * 1024 * 1024 + 82));
  const data = await exportChecked();
  assert.equal(data.import_warning, undefined);
  const response = await ctx.request('/api/migration/import', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).worlds.length, 1);
});

test('单张图片超过 5 MiB 时，即使整张卡没超限也要提示', async () => {
  writeUploadFile(ctx.sandbox, avatar, Buffer.alloc(5 * 1024 * 1024 + 82));
  const data = await exportChecked();
  assert.ok(data.worlds.every(card => Buffer.byteLength(JSON.stringify(card)) <= 8 * 1024 * 1024));
  assert.match(data.import_warning, /世界卡.*头像过大/);
});

test('6 MiB 图片编码后世界卡超限，保留原始数据并附上校验结果', async () => {
  writeUploadFile(ctx.sandbox, avatar, Buffer.alloc(6 * 1024 * 1024 + 82));
  const data = await exportChecked();
  assert.ok(data.worlds.some(card => Buffer.byteLength(JSON.stringify(card)) > 8 * 1024 * 1024));
  assert.match(data.import_warning, /世界卡.*导入卡过大/);
  const original = await (await ctx.request('/api/migration/export')).json();
  assert.equal(original.import_warning, undefined);
});

test('即使整张卡很小也要按导入规则检查字段', async () => {
  writeUploadFile(ctx.sandbox, avatar, '图片');
  insertWorld(db, { name: '名'.repeat(201) });
  assert.match((await exportChecked()).import_warning, /world.name 过长/);
});
