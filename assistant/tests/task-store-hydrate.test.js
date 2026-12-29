import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { createTestSandbox, freshImportUncached } from '../../backend/tests/helpers/test-env.js';

const sandbox = createTestSandbox('assistant-task-hydrate');
sandbox.setEnv();

const now = Date.now();
const insert = sandbox.db.prepare(`
  INSERT INTO assistant_tasks (
    id, status, context_json, messages_json, pending_user_messages_json, model_context_json, created_at, error, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const seeds = [
  { id: 'task-aaaaaaa1', status: 'completed', context: {}, messages: [], pendingUserMessages: [], createdAt: 1, modelContext: null, error: null },
  { id: 'task-aaaaaaa2', status: 'failed', context: {}, messages: [], pendingUserMessages: [], createdAt: 1, modelContext: null, error: 'boom' },
  { id: 'task-bbbbbbb1', status: 'running', context: { worldId: 'w' }, messages: [
    { id: 'm1', role: 'user', content: 'x' },
    { id: 'call-1', role: 'tool_call', toolName: 'read', summary: 'world', status: 'running' },
  ], pendingUserMessages: ['继续'], createdAt: 1, modelContext: { summary: 'old', untilId: 'm1' }, error: null },
  // 旧版本遗留的审批 / 暂停状态：新版本没有这两种状态，按重启中断处理
  { id: 'task-bbbbbbb2', status: 'awaiting_approval', context: {}, messages: [], pendingUserMessages: [], createdAt: 1, modelContext: null, error: null },
  { id: 'task-ccccccc1', status: 'paused', context: {}, messages: [], pendingUserMessages: [], createdAt: 2, modelContext: null, error: null },
];
for (const s of seeds) {
  insert.run(
    s.id,
    s.status,
    JSON.stringify(s.context),
    JSON.stringify(s.messages),
    JSON.stringify(s.pendingUserMessages),
    s.modelContext ? JSON.stringify(s.modelContext) : null,
    s.createdAt,
    s.error,
    now,
  );
}

sandbox.db.prepare('UPDATE assistant_tasks SET context_usage_json = ? WHERE id = ?')
  .run(JSON.stringify({ tokens: 3000, limit: 122880 }), 'task-bbbbbbb1');

fs.writeFileSync(path.join(sandbox.assistantStateDir, 'task-ddddddd1.json'), JSON.stringify({
  id: 'task-ddddddd1',
  status: 'completed',
  context: { worldId: 'legacy' },
  messages: [{ id: 'm3', role: 'user', content: 'legacy' }],
  pendingUserMessages: [],
  createdAt: 3,
  version: 1,
}));

const taskStore = await freshImportUncached('assistant/server/task-store.js');
// hydrate 已从模块加载期改为显式调用（server.js 启动时触发），测试需手动触发
taskStore.hydrateAssistantTasks();

after(() => {
  sandbox.cleanup();
});

test('hydrate: 终态任务原样保留', () => {
  assert.equal(taskStore.getTask('task-aaaaaaa1').status, 'completed');
  assert.equal(taskStore.getTask('task-aaaaaaa2').status, 'failed');
});

test('hydrate: running 保留为可恢复状态，运行中的工具记录标为中断', () => {
  const t1 = taskStore.getTask('task-bbbbbbb1');
  assert.equal(t1.status, 'running');
  assert.equal(t1.error, undefined);
  assert.deepEqual(t1.context, { worldId: 'w' });
  assert.deepEqual(t1.pendingUserMessages, ['继续']);
  assert.equal(t1.modelContext.summary, 'old');
  assert.deepEqual(taskStore.buildTaskSnapshot(t1).contextUsage, { tokens: 3000, limit: 122880 });
  assert.equal(t1.messages[1].status, 'error');

  const raw = sandbox.db.prepare('SELECT status, error FROM assistant_tasks WHERE id = ?').get('task-bbbbbbb1');
  assert.equal(raw.status, 'running');
  assert.equal(raw.error, null);
});

test('hydrate: 旧版审批 / 暂停状态转为重启中断，可继续恢复', () => {
  for (const id of ['task-bbbbbbb2', 'task-ccccccc1']) {
    const t = taskStore.getTask(id);
    assert.equal(t.status, 'failed');
    assert.equal(t.error, taskStore.RESTART_INTERRUPTED_ERROR);
  }
});

test('hydrate: 旧 JSON sidecar 导入到 SQLite', () => {
  const imported = sandbox.db.prepare('SELECT status, context_json FROM assistant_tasks WHERE id = ?').get('task-ddddddd1');
  assert.equal(imported.status, 'completed');
  assert.match(imported.context_json, /legacy/);
  assert.equal(fs.existsSync(sidecar('task-ddddddd1')), false);
});

function sidecar(id) {
  return path.join(sandbox.assistantStateDir, `${id}.json`);
}

function legacy(id) {
  return { version: 1, id, status: 'running', context: {}, createdAt: 2,
    messages: [{ role: 'user', content: 'OLD' }], pendingUserMessages: ['旧消息'] };
}

const readRow = sandbox.db.prepare('SELECT * FROM assistant_tasks WHERE id = ?');

test('hydrate: SQLite 优先，冲突文件保留但删除任务后不会重新导入', () => {
  const id = 'task-conflict';
  const messages = [{ role: 'user', content: 'NEW' }];
  const pending = [{ id: 'pending', content: '继续' }];
  insert.run(id, 'running', '{}', JSON.stringify(messages), JSON.stringify(pending), null, 1, null, 10);
  const before = readRow.get(id);
  for (const updatedAt of [2, 20]) {
    fs.writeFileSync(sidecar(id), JSON.stringify({ ...legacy(id), updatedAt }));
    taskStore.hydrateAssistantTasks();
    assert.deepEqual(readRow.get(id), before);
    assert.deepEqual(taskStore.getTask(id).messages, messages);
    assert.deepEqual(taskStore.getTask(id).pendingUserMessages, pending);
  }
  taskStore.deleteTask(id);
  taskStore.hydrateAssistantTasks();
  assert.equal(taskStore.getTask(id), null);
  const archived = fs.readdirSync(sandbox.assistantStateDir)
    .filter((name) => name.startsWith(`${id}.json.`))
    .map((name) => JSON.parse(fs.readFileSync(path.join(sandbox.assistantStateDir, name), 'utf8')))
    .sort((a, b) => a.updatedAt - b.updatedAt);
  assert.deepEqual(archived, [2, 20].map((updatedAt) => ({ ...legacy(id), updatedAt })));
});

test('hydrate: 长文件名冲突仍能归档，删除任务不会丢失旧副本', () => {
  const id = `task-${'a'.repeat(230)}`;
  const raw = JSON.stringify(legacy(id));
  insert.run(id, 'completed', '{}', '[]', '[]', null, 1, null, 1);
  fs.writeFileSync(sidecar(id), raw);
  taskStore.hydrateAssistantTasks();
  taskStore.deleteTask(id);
  assert.equal(readRow.get(id), undefined);
  assert.equal(fs.existsSync(sidecar(id)), false);
  const files = fs.readdirSync(sandbox.assistantStateDir);
  assert.ok(files.some((name) => name.endsWith('.conflict') &&
    fs.readFileSync(path.join(sandbox.assistantStateDir, name), 'utf8') === raw));
});

test('hydrate: 清理失败后重启不回滚新消息，也不重新排入已取出的消息', async (t) => {
  const id = 'task-cleanup';
  fs.writeFileSync(sidecar(id), JSON.stringify(legacy(id)));
  const unlink = t.mock.method(fs, 'unlinkSync', () => { throw new Error('busy'); });
  taskStore.hydrateAssistantTasks();
  unlink.mock.restore();
  assert.ok(fs.existsSync(sidecar(id)));
  assert.deepEqual(taskStore.takeUserMessages(id), [{ content: '旧消息' }]);
  taskStore.queueUserMessage(id, '新消息', 'm2');
  const before = readRow.get(id);
  const restarted = await freshImportUncached('assistant/server/task-store.js');
  restarted.hydrateAssistantTasks();
  restarted.hydrateAssistantTasks();
  assert.deepEqual(readRow.get(id), before);
  assert.deepEqual(restarted.takeUserMessages(id), [{ content: '新消息', id: 'm2' }]);
  assert.equal(fs.existsSync(sidecar(id)), false);
});

test('hydrate: 未写入 SQLite 的原文件保留到下次启动再试', () => {
  const id = 'task-retry';
  const raw = JSON.stringify(legacy(id));
  fs.writeFileSync(sidecar(id), raw);
  sandbox.db.exec(`CREATE TRIGGER fail_import BEFORE INSERT ON assistant_tasks
    WHEN NEW.id = 'task-retry' BEGIN SELECT RAISE(ABORT, 'busy'); END`);
  try {
    taskStore.hydrateAssistantTasks();
    assert.equal(readRow.get(id), undefined);
    assert.equal(fs.readFileSync(sidecar(id), 'utf8'), raw);
  } finally {
    sandbox.db.exec('DROP TRIGGER fail_import');
  }
  taskStore.hydrateAssistantTasks();
  assert.deepEqual(taskStore.getTask(id).pendingUserMessages, ['旧消息']);
  assert.equal(fs.existsSync(sidecar(id)), false);
});

test('hydrate: 无关 JSON 和文件名不匹配的任务不能导入或删除其他文件', () => {
  const id = 'task-target';
  fs.writeFileSync(sidecar(id), 'broken');
  for (const name of ['plan', 'task-different']) {
    fs.writeFileSync(sidecar(name), JSON.stringify(legacy(id)));
  }
  taskStore.hydrateAssistantTasks();
  assert.equal(readRow.get(id), undefined);
  assert.equal(fs.readFileSync(sidecar(id), 'utf8'), 'broken');
});

test('hydrate: 归档被锁时保留权威行，改为淘汰下一条，重启不重放旧队列', async (t) => {
  const id = 'task-locked';
  const raw = JSON.stringify(legacy(id));
  const store = await freshImportUncached('assistant/server/task-store.js');
  const count = sandbox.db.prepare('SELECT COUNT(*) AS n FROM assistant_tasks').get().n;
  t.after(() => sandbox.db.exec("DELETE FROM assistant_tasks WHERE id LIKE 'task-fill%' OR id = 'task-locked'"));
  insert.run(id, 'completed', '{}', '[]', '[]', null, 1, null, 1);
  for (let i = 0; i < store.MAX_RETAINED_TASKS - count; i++) {
    insert.run(`task-fill${i}`, 'completed', '{}', '[]', '[]', null, 1, null, i + 2);
  }
  fs.writeFileSync(sidecar(id), raw);
  const rename = t.mock.method(fs, 'renameSync', () => { throw new Error('busy'); });
  store.hydrateAssistantTasks();
  assert.equal(store.getTask(id)?.status, 'completed');
  assert.equal(store.getTask('task-fill0'), null);
  assert.equal(readRow.get('task-fill0'), undefined);
  assert.ok(readRow.get('task-fill1'));
  store.deleteTask(id);
  assert.ok(store.getTask(id));
  assert.equal(readRow.get(id).pending_user_messages_json, '[]');
  assert.equal(fs.readFileSync(sidecar(id), 'utf8'), raw);
  rename.mock.restore();
  const restarted = await freshImportUncached('assistant/server/task-store.js');
  restarted.hydrateAssistantTasks();
  assert.equal(restarted.getTask(id).status, 'completed');
  assert.deepEqual(restarted.takeUserMessages(id), []);
  assert.equal(fs.existsSync(sidecar(id)), false);
});

test('hydrate: 无法识别的消息队列不得按空队列导入并删除原件', () => {
  const id = 'task-unknown';
  const raw = JSON.stringify({ ...legacy(id), pendingUserMessages: { content: '继续' } });
  fs.writeFileSync(sidecar(id), raw);
  taskStore.hydrateAssistantTasks();
  assert.equal(readRow.get(id), undefined);
  assert.equal(fs.readFileSync(sidecar(id), 'utf8'), raw);
});
