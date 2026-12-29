import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');

function run(t, fail, { repo = root, filename = 'result.json', env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'we-context-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, filename);
  const cli = spawnSync(process.execPath, [
    'scripts/eval-context/run.mjs', '--repo', repo, '--out', out,
    '--rounds', '4', '--rollback-to', '2', '--restart-at', '2', '--fail', fail, '--assert-main-window', '1',
  ], { cwd: root, encoding: 'utf8', timeout: 30000, env: { SystemRoot: process.env.SystemRoot, TMPDIR: dir, TEMP: dir, TMP: dir, ...env } });
  assert.ifError(cli.error);
  return { ...cli, out };
}

test('主模型失败仍输出报告，不能把缺失的探针提示词算作零污染', (t) => {
  const { status, stderr, out } = run(t, 'main');
  assert.equal(status, 1);
  assert.match(stderr, /主模型调用失败/);
  const report = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(report.mainTurnsReached, 4);
  assert.deepEqual(report.mainFailedRounds, [1, 2, 3, 4, 999]);
  assert.equal(report.rollback.probeReachedMain, true);
  assert.equal(report.rollback.leakedFacts, null);
  assert.equal(report.rollback.factsKeptAfterRollback, null);
  assert.equal(JSON.parse(fs.readFileSync(out.replace('.json', '.prompts.json'), 'utf8'))[999], null);
});

test('故意让辅助调用失败不影响主模型窗口断言', (t) => {
  const { status, stderr, out } = run(t, 'index', { filename: 'report' });
  assert.ok(fs.existsSync(`${out}.prompts.json`));
  assert.equal(status, 0, stderr);
  const report = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.ok(report.aux.index.failed > 0);
  assert.equal(report.rollback.leakedFacts, 0);
  assert.ok(report.rollback.factsKeptAfterRollback.factsKept > 0);
});

test('评测后端不读写外部指定的数据库、配置或上传目录', (t) => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'we-context-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const db = path.join(outside, 'worldengine.db');
  const config = path.join(outside, 'config.json');
  const sentinel = '{"llm":{"provider":"llamacpp","base_url":"http://127.0.0.1:1"}}';
  fs.writeFileSync(db, 'not a database');
  fs.writeFileSync(config, sentinel);
  const { status, stderr } = run(t, '', { env: {
    WE_DATA_DIR: outside, WE_DB_PATH: db, WE_CONFIG_PATH: config, WE_UPLOADS_DIR: path.join(outside, 'uploads'),
    HOST: '::1', WE_DISABLE_AUTOSTART: 'true',
  } });
  assert.equal(status, 0, stderr);
  assert.equal(fs.readFileSync(db, 'utf8'), 'not a database');
  assert.equal(fs.readFileSync(config, 'utf8'), sentinel);
  assert.deepEqual(fs.readdirSync(outside).sort(), ['config.json', 'worldengine.db']);
});

test('重启后回退请求报错也会回收后端进程', (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'we-context-repo-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const backend = path.join(repo, 'backend');
  fs.mkdirSync(backend);
  fs.writeFileSync(path.join(backend, 'server.js'), `
    require('node:fs').appendFileSync('pids', process.pid + '\\n');
    require('node:http').createServer((req, res) => {
      if (req.url.endsWith('/messages')) res.writeHead(500).end('rollback failed');
      else res.end('{"id":1}');
    }).listen(Number(process.env.PORT), '127.0.0.1');
  `);
  const { status, stderr } = run(t, 'main', { repo });
  const pids = fs.readFileSync(path.join(backend, 'pids'), 'utf8').trim().split('\n').map(Number);
  const alive = pids.filter((pid) => {
    assert.ok(Number.isInteger(pid) && pid > 0);
    try { process.kill(pid, 0); return true; } catch (error) {
      assert.equal(error.code, 'ESRCH');
      return false;
    }
  });
  for (const pid of alive) process.kill(pid, 'SIGKILL');
  assert.equal(status, 1);
  assert.match(stderr, /rollback failed/);
  assert.equal(pids.length, 2);
  assert.deepEqual(alive, []);
});
