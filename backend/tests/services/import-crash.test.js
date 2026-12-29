import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createTestSandbox, writeUploadFile } from '../helpers/test-env.js';

const worker = `
  import fs from 'node:fs';
  import db from './db/index.js';
  const point = process.env.KILL_AT;
  const kill = () => {
    fs.writeSync(1, 'kill:' + point);
    process.kill(process.pid, 'SIGKILL');
  };
  if (process.env.NO_LINKS === '1') {
    fs.linkSync = () => { throw Object.assign(new Error('no links'), { code: 'ENOTSUP' }); };
  }
  const open = fs.openSync;
  fs.openSync = (file, ...args) => {
    const fd = open(file, ...args);
    if (point === 'empty' && String(file).endsWith('.png') && args[0] === 'wx') kill();
    return fd;
  };
  const write = fs.writeFileSync;
  fs.writeFileSync = (file, data, ...args) => {
    if (point === 'partial' && typeof file === 'number' && Buffer.isBuffer(data)) {
      write(file, data.subarray(0, 1), ...args);
      kill();
    }
    write(file, data, ...args);
  };
  const link = fs.linkSync;
  fs.linkSync = (from, to) => {
    link(from, to);
    if (point === 'image') kill();
  };
  let published = false;
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    rename(from, to);
    if (point === 'conflict' && to.endsWith('.conflict')) kill();
    if (to !== process.env.WE_CONFIG_PATH) return;
    published = true;
    if (point === 'rename' || point === 'restore' || point === 'settings') kill();
  };
  if (point === 'restore' || point === 'conflict' || !point) {
    await import('./server.js');
  } else {
    const transaction = db.transaction.bind(db);
    db.transaction = fn => {
      const tx = transaction(fn);
      const wrap = run => (...args) => {
        const value = run(...args);
        if (point === 'commit' && published && !db.inTransaction) kill();
        return value;
      };
      return Object.assign(wrap(tx), { immediate: wrap(tx.immediate) });
    };
    const { importMigration, importWorld, importGlobalSettings } = await import('./services/import-export.js');
    const migration = { format: 'worldengine-migration-v1', global_settings: {
      chat: { format: 'worldengine-global-settings-v1', config: { global_system_prompt: 'new' },
        custom_css_snippets: [{ name: 'new', content: 'body {}' }] },
    }, worlds: [{ format: 'worldengine-world-v1', world: {
      name: 'new', cover_base64: 'YWJj', cover_mime: 'image/png',
    } }] };
    if (point === 'image' || point === 'partial') importWorld(migration.worlds[0]);
    else if (point === 'settings') importGlobalSettings(migration.global_settings.chat);
    else importMigration(migration);
  }
`;

function setup(t) {
  const sandbox = createTestSandbox('import-crash', { global_system_prompt: 'old', provider_keys: { mock: 'private-key' } });
  t.after(() => sandbox.cleanup());
  sandbox.setEnv();
  writeUploadFile(sandbox, 'avatars/existing.png', 'old');
  const configPath = path.join(sandbox.root, 'custom.json');
  fs.renameSync(sandbox.configPath, configPath);
  function run(point = '', noLinks = false) {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', worker], {
      cwd: path.resolve(import.meta.dirname, '../..'), timeout: 15000, encoding: 'utf8',
      env: { ...process.env, WE_CONFIG_PATH: configPath, KILL_AT: point, NO_LINKS: Number(noLinks) },
    });
    assert.ifError(child.error);
    assert.doesNotMatch(child.stdout + child.stderr, /private-key/);
    if (point) {
      assert.ok(child.stdout.includes('kill:' + point), child.stderr);
      if (process.platform === 'win32') assert.notEqual(child.status, 0);
      else assert.equal(child.signal, 'SIGKILL', child.stderr);
    } else assert.equal(child.status, 0, child.stderr);
  }
  const avatars = path.join(sandbox.uploadsDir, 'avatars');
  return { ...sandbox, configPath, avatars, run, config: () => JSON.parse(fs.readFileSync(configPath)) };
}

test('单独导入世界卡时图片已发布但事务未提交，启动清除孤图', t => {
  const { run, avatars } = setup(t);
  run('image');
  assert.equal(fs.readdirSync(avatars).filter(name => name.endsWith('.png')).length, 2);
  run();
  assert.deepEqual(fs.readdirSync(avatars), ['existing.png']);
});

test('单独导入设置后进程终止，启动不覆盖外部修改', t => {
  const { run, config, configPath } = setup(t);
  run('settings');
  assert.equal(config().global_system_prompt, 'new');
  fs.writeFileSync(configPath, JSON.stringify({ ...config(), global_system_prompt: 'external' }));
  run();
  run();
  assert.equal(config().global_system_prompt, 'external');
});

test('外部修改其它设置后保留原配置副本，归档时再次中断也不丢失', t => {
  const { run, config, configPath, root } = setup(t);
  run('settings');
  fs.writeFileSync(configPath, JSON.stringify({ ...config(), global_post_prompt: 'external' }));
  run('conflict');
  run();
  run();
  assert.equal(config().global_post_prompt, 'external');
  const conflicts = fs.readdirSync(root).filter(name => name.endsWith('.conflict'));
  assert.equal(conflicts.length, 1);
  const original = JSON.parse(fs.readFileSync(path.join(root, conflicts[0])));
  assert.equal(original.global_system_prompt, 'old');
  assert.equal(original.provider_keys.mock, 'private-key');
});

for (const noLinks of [true, false]) {
  test(`启动保留外部原地修改的封面，仍恢复配置，禁用硬链接=${noLinks}`, t => {
  const { run, config, avatars } = setup(t);
  run('rename', noLinks);
  const target = fs.readdirSync(avatars).find(name => name.endsWith('.png') && name !== 'existing.png');
  fs.writeFileSync(path.join(avatars, target), 'external');
  run();
  assert.equal(config().global_system_prompt, 'old');
  assert.equal(fs.readFileSync(path.join(avatars, target), 'utf8'), 'external');
  });
}

test('无硬链接：独占创建后立即终止，重启不留空图', t => {
  const { run, avatars } = setup(t);
  run('empty', true);
  run();
  run();
  assert.deepEqual(fs.readdirSync(avatars), ['existing.png']);
});

test('无硬链接：发布后外部截短封面，重启保留编辑', t => {
  const { run, avatars } = setup(t);
  run('rename', true);
  const file = fs.readdirSync(avatars).find(name => name.endsWith('.png') && name !== 'existing.png');
  fs.truncateSync(path.join(avatars, file), 1);
  run();
  assert.equal(fs.readFileSync(path.join(avatars, file), 'utf8'), 'a');
});

test('归档冲突时中断后，外部恢复导入版也能正常启动', t => {
  const { run, configPath, root } = setup(t);
  run('settings');
  const imported = fs.readFileSync(configPath);
  fs.writeFileSync(configPath, '{}');
  run('conflict');
  fs.writeFileSync(configPath, imported);
  run();
  run();
  const archive = fs.readdirSync(root).find(name => name.endsWith('.old.conflict'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, archive))).global_system_prompt, 'old');
  assert.equal(JSON.parse(fs.readFileSync(configPath)).global_system_prompt, 'new');
});

test('无硬链接：图片只写入一部分就终止，重启撤销本次写入', t => {
  const { run, avatars } = setup(t);
  run('partial', true);
  const imported = fs.readdirSync(avatars).find(name => name.endsWith('.png') && name !== 'existing.png');
  assert.equal(fs.readFileSync(path.join(avatars, imported), 'utf8'), 'a');
  run();
  run();
  assert.deepEqual(fs.readdirSync(avatars), ['existing.png']);
});

test('无硬链接：外部用相同内容替换封面后不删除新文件', t => {
  const { run, avatars, config } = setup(t);
  run('rename', true);
  const target = fs.readdirSync(avatars).find(name => name.endsWith('.png') && name !== 'existing.png');
  const replacement = path.join(avatars, 'replacement');
  fs.writeFileSync(replacement, 'abc');
  fs.renameSync(replacement, path.join(avatars, target));
  run();
  assert.equal(config().global_system_prompt, 'old');
  assert.equal(fs.readFileSync(path.join(avatars, target), 'utf8'), 'abc');
});

for (const point of ['rename', 'restore', 'commit', 'copy-rename', 'copy-commit']) {
  test(`迁移被强制终止后连续启动：${point}`, t => {
    const { db, run, avatars, config } = setup(t);
    run(point === 'restore' ? 'rename' : point.replace('copy-', ''), point.startsWith('copy-'));
    assert.equal(config().global_system_prompt, 'new');
    assert.equal(fs.readdirSync(avatars).filter(name => name.endsWith('.png')).length, 2);
    if (point === 'restore') run('restore');
    const committed = point.endsWith('commit');
    for (let i = 0; i < 2; ++i) {
      run();
      assert.equal(config().global_system_prompt, committed ? 'new' : 'old');
      assert.equal(config().provider_keys.mock, 'private-key');
      const rows = db.prepare('SELECT cover_path FROM worlds').all();
      assert.equal(rows.length, Number(committed));
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM custom_css_snippets').get().n, rows.length);
      assert.equal(fs.readdirSync(avatars).length, rows.length + 1);
      assert.equal(fs.readFileSync(path.join(avatars, 'existing.png'), 'utf8'), 'old');
      if (committed) assert.equal(fs.readFileSync(path.join(avatars, path.basename(rows[0].cover_path)), 'utf8'), 'abc');
    }
  });
}
