import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createTestSandbox, freshImport, writeUploadFile } from '../helpers/test-env.js';
import { insertWorld, insertPersona, insertSession, insertMessage } from '../helpers/fixtures.js';

const sandbox = createTestSandbox('world-delete');
sandbox.setEnv();
after(() => sandbox.cleanup());
const { db, root, uploadsDir } = sandbox;
const { importWorld, exportWorld } = await freshImport('backend/services/import-export.js');
const { deleteWorld, getWorldById } = await freshImport('backend/services/worlds.js');
await freshImport('backend/services/cleanup-registrations.js');
const template = exportWorld(insertWorld(db).id);
const avatar = { avatar_base64: 'YWJj', avatar_mime: 'image/png' };

function seed() {
  fs.mkdirSync(path.join(uploadsDir, 'avatars'), { recursive: true });
  const world = importWorld({
    ...template,
    world: { name: '导入世界', cover_base64: 'YWJj', cover_mime: 'image/png' },
    personas: [{ name: '玩家甲', ...avatar }, { name: '玩家乙', ...avatar }],
    characters: [{ name: '角色', ...avatar }],
  });
  const character = db.prepare('SELECT * FROM characters WHERE world_id = ?').get(world.id);
  const personas = db.prepare('SELECT * FROM personas WHERE world_id = ?').all(world.id);
  const files = [world.cover_path, character.avatar_path, ...personas.map(p => p.avatar_path)]
    .map(file => path.join(uploadsDir, file));
  const chat = insertSession(db, { character_id: character.id });
  const writing = insertSession(db, { mode: 'writing', world_id: world.id });
  for (const session of [chat, writing]) {
    const dir = path.join(root, 'daily', session.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '2026-01-01.md'), '日记');
    const attachment = `attachments/${session.id}_0.png`;
    insertMessage(db, session.id, { id: session.id, attachments: [attachment] });
    files.push(dir, writeUploadFile(sandbox, attachment, '附件'));
  }
  assert.equal(files.length, 8);
  assert.ok(files.every(file => fs.existsSync(file)));
  return { world, files, writing };
}

test('删除导入世界清除封面、全部玩家、角色、聊天与写作附件和日记，不影响另一世界', async () => {
  const { world, files } = seed();
  const other = seed();
  await deleteWorld(world.id);
  assert.equal(getWorldById(world.id), undefined);
  assert.deepEqual(files.filter(file => fs.existsSync(file)), []);
  assert.ok(getWorldById(other.world.id));
  assert.ok(other.files.every(file => fs.existsSync(file)));
});

test('数据库拒绝删除时不丢失任何文件', async () => {
  const { world, files } = seed();
  db.exec("CREATE TRIGGER block_delete BEFORE DELETE ON worlds BEGIN SELECT RAISE(ABORT, 'blocked'); END");
  try {
    await assert.rejects(deleteWorld(world.id), /blocked/);
    assert.ok(getWorldById(world.id));
    assert.deepEqual(files.filter(file => !fs.existsSync(file)), []);
  } finally {
    db.exec('DROP TRIGGER block_delete');
  }
});

test('保留共享、非所属和越界路径，删除上传命名的头像', async () => {
  const { world, writing } = seed();
  const other = insertWorld(db);
  insertPersona(db, other.id, { avatar_path: world.cover_path });
  const persona = insertPersona(db, world.id, { id: 'owner', avatar_path: 'avatars/persona-owner.jpg' });
  const sharedAttachment = `attachments/${writing.id}_0.png`;
  const otherSession = insertSession(db, { world_id: other.id, mode: 'writing' });
  insertMessage(db, otherSession.id, { attachments: [sharedAttachment] });
  const owned = writeUploadFile(sandbox, persona.avatar_path, '头像');
  insertPersona(db, world.id, { avatar_path: 'avatars/unowned.png' });
  const unowned = writeUploadFile(sandbox, 'avatars/unowned.png', '保留');
  const outside = writeUploadFile(sandbox, '../outside.png', '保留');
  insertMessage(db, writing.id, { attachments: ['../outside.png'] });
  insertSession(db, { mode: 'writing', world_id: world.id, id: '../keep' });
  const keep = path.join(root, 'keep');
  fs.mkdirSync(keep);
  await deleteWorld(world.id);
  assert.equal(fs.existsSync(owned), false);
  assert.ok(fs.existsSync(path.join(uploadsDir, world.cover_path)));
  assert.ok(fs.existsSync(path.join(uploadsDir, sharedAttachment)));
  for (const file of [unowned, outside, keep]) assert.ok(fs.existsSync(file));
});

test('不沿符号链接进入其它目录清理', async () => {
  const { world, files, writing } = seed();
  const avatars = path.join(uploadsDir, 'avatars');
  const moved = path.join(root, 'moved-avatars');
  const diary = path.join(root, 'daily', writing.id);
  const movedDiary = path.join(root, 'moved-diary');
  fs.renameSync(avatars, moved);
  fs.renameSync(diary, movedDiary);
  try {
    fs.symlinkSync(moved, avatars, 'junction');
    fs.symlinkSync(movedDiary, diary, 'junction');
    await deleteWorld(world.id);
    assert.ok(files.slice(0, 4).every(file => fs.existsSync(file)));
    assert.ok(fs.lstatSync(diary).isSymbolicLink());
    assert.equal(fs.readFileSync(path.join(diary, '2026-01-01.md'), 'utf8'), '日记');
  } finally {
    fs.rmSync(avatars, { force: true });
    fs.renameSync(moved, avatars);
  }
});

test('删除上传封面时跳过异常路径，不把已成功的删除报告为失败', async () => {
  const world = insertWorld(db);
  const cover = `avatars/world_${world.id}.jpg`;
  db.prepare('UPDATE worlds SET cover_path = ? WHERE id = ?').run(cover, world.id);
  const uploaded = writeUploadFile(sandbox, cover, '封面');
  insertSession(db, { world_id: world.id, mode: 'writing', id: 'x'.repeat(300) });
  await deleteWorld(world.id);
  assert.equal(fs.existsSync(uploaded), false);
});
