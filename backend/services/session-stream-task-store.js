import { randomUUID } from 'node:crypto';
import { withSessionStateTransaction } from '../db/queries/session-state-batch.js';

import {
  deleteSessionStreamTask,
  deleteSessionStreamTasks,
  getSessionStreamTask,
  listSessionStreamTasks,
  updateSessionStreamProgress,
  upsertSessionStreamTask,
} from '../db/queries/session-stream-tasks.js';
import { createLogger, formatMeta } from '../utils/logger.js';
import { RESTART_INTERRUPTED_ERROR } from '../../shared/runtime-constants.mjs';

const log = createLogger('stream-task', 'cyan');

const tasks = new Map();
const sseClients = new Map();

const ACTIVE_STREAM_TASK_STATUSES = new Set(['streaming', 'postprocessing']);
const TERMINAL_STREAM_TASK_STATUSES = new Set(['completed', 'failed', 'cancelled']);

function cloneTask(task) {
  return {
    id: task.id,
    gen: typeof task.gen === 'number' ? task.gen : 0,
    sessionId: task.sessionId,
    mode: task.mode,
    status: task.status,
    messages: Array.isArray(task.messages) ? task.messages : [],
    streamingText: typeof task.streamingText === 'string' ? task.streamingText : '',
    continuingMessageId: task.continuingMessageId ?? null,
    continuingText: typeof task.continuingText === 'string' ? task.continuingText : '',
    options: Array.isArray(task.options) ? task.options : [],
    activatedEntries: Array.isArray(task.activatedEntries) ? task.activatedEntries : [],
    error: typeof task.error === 'string' ? task.error : undefined,
    createdAt: typeof task.createdAt === 'number' ? task.createdAt : Date.now(),
    updatedAt: typeof task.updatedAt === 'number' ? task.updatedAt : Date.now(),
  };
}

// 流式 delta 的进度落库节流：每个 token 同步写 SQLite（Windows 上单次 ~200ms）会卡死事件循环。
// 至多每 PROGRESS_FLUSH_INTERVAL_MS 写一次，尾部补写；整行 persist 会顺带写入最新进度并取消待写。
// 代价：后端崩溃/重启时最多丢失最近 1 秒的流式文本（恢复出的半截正文稍短）。
export const PROGRESS_FLUSH_INTERVAL_MS = 1000;
const progressFlushState = new Map(); // sessionId -> { lastAt, timer }

function cancelProgressFlush(sessionId) {
  const state = progressFlushState.get(sessionId);
  if (state?.timer) clearTimeout(state.timer);
  progressFlushState.delete(sessionId);
}

function flushProgress(task) {
  const state = progressFlushState.get(task.sessionId);
  if (state) state.timer = null;
  // 已被同 session 新任务取代时不写，避免旧进度覆盖新任务行（UPDATE 以 session_id 为键）
  if (tasks.get(task.sessionId) !== task) return;
  try {
    updateSessionStreamProgress(task.sessionId, {
      streamingText: task.streamingText,
      continuingText: task.continuingText,
      updatedAt: task.updatedAt,
    });
  } catch (err) {
    log.error(`PROGRESS FLUSH FAIL  ${formatMeta({ session: task.sessionId.slice(0, 8), msg: err?.message })}`);
  }
  // 间隔从写完开始计：同步写本身慢（磁盘繁忙）时不会紧接着再写
  if (state) state.lastAt = Date.now();
}

function scheduleProgressFlush(task) {
  let state = progressFlushState.get(task.sessionId);
  if (!state) {
    state = { lastAt: 0, timer: null };
    progressFlushState.set(task.sessionId, state);
  }
  if (state.timer) return;
  const wait = PROGRESS_FLUSH_INTERVAL_MS - (Date.now() - state.lastAt);
  if (wait <= 0) {
    flushProgress(task);
    return;
  }
  state.timer = setTimeout(() => flushProgress(task), wait);
  state.timer.unref?.();
}

function persist(task) {
  if (!task) return;
  upsertSessionStreamTask(cloneTask(task));
  if (tasks.get(task.sessionId) === task) cancelProgressFlush(task.sessionId);
}

function touch(task) {
  task.updatedAt = Date.now();
}

function writeSse(res, payload) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

// 流式请求和恢复快照共用会话生命周期。
export const activeStreams = new Map();

// 旧任务与正文同时从数据库失效；仅在最外层事务成功后撤销内存任务和 SSE。
export function commitStreamReset(resolveScope, change) {
  const { scope, result } = withSessionStateTransaction(() => {
    const scope = resolveScope();
    deleteSessionStreamTasks([...scope.sessions]);
    return { scope, result: change(scope) };
  });
  for (const id of scope.sessions) clearStoryStream(id);
  return result;
}

function clearStoryStream(sessionId) {
  activeStreams.get(sessionId)?.abort();
  activeStreams.delete(sessionId);
  cancelProgressFlush(sessionId);
  tasks.delete(sessionId);
  closeSessionStreamSse(sessionId);
}

export function hydrateSessionStreamTasks() {
  const rows = listSessionStreamTasks();
  let restored = 0;
  let interrupted = 0;
  let purged = 0;
  // 收集要 purge 的 sessionId，循环结束后一次性批量删除，避免循环内逐行 DELETE
  const toPurge = [];
  for (const row of rows) {
    // 候选稿的消息仅用于流式显示。重启时以事务中实际提交的故事为准。
    if (row.id.startsWith('candidate-')) {
      toPurge.push(row.sessionId);
      tasks.delete(row.sessionId);
      continue;
    }
    const task = cloneTask(row);
    if (ACTIVE_STREAM_TASK_STATUSES.has(task.status)) {
      task.status = 'failed';
      task.error = RESTART_INTERRUPTED_ERROR;
      touch(task);
      persist(task);
      interrupted += 1;
      tasks.set(task.sessionId, task);
      // 恢复的中断任务也要安排驱逐：否则每个曾被中断的 session 永久占一行内存；
      // DB 行保留，驱逐后 recover 仍可走 DB fallback 找回。
      scheduleEviction(task.sessionId);
      restored += 1;
      continue;
    }
    // 终态任务（且非 restart 中断残留）不再恢复进内存（恢复后永不被驱逐，会无限堆积）；
    // 行本身已无用途（recover 链路只认 RESTART_INTERRUPTED_ERROR 的失败行），从 DB 批量删掉。
    if (!(task.status === 'failed' && task.error === RESTART_INTERRUPTED_ERROR)) {
      toPurge.push(task.sessionId);
      purged += 1;
      continue;
    }
    tasks.set(task.sessionId, task);
    scheduleEviction(task.sessionId);
    restored += 1;
  }
  if (toPurge.length > 0) {
    try {
      deleteSessionStreamTasks(toPurge);
    } catch (err) {
      log.error(`HYDRATE PURGE FAIL  ${formatMeta({ count: toPurge.length, msg: err?.message })}`);
    }
  }
  if (restored > 0 || purged > 0) {
    log.info(`HYDRATE  ${formatMeta({ restored, interrupted, purged })}`);
  }
}

export function buildSessionStreamSnapshot(task) {
  if (!task) return null;
  return cloneTask(task);
}

export function getSessionStreamTaskSnapshot(sessionId) {
  const inMemory = tasks.get(sessionId);
  if (inMemory) return buildSessionStreamSnapshot(inMemory);
  const fromDb = getSessionStreamTask(sessionId);
  return fromDb ? buildSessionStreamSnapshot(fromDb) : null;
}

export function getRecoverableSessionStreamTask(sessionId) {
  const task = getSessionStreamTaskSnapshot(sessionId);
  if (!task) return null;
  if (ACTIVE_STREAM_TASK_STATUSES.has(task.status)) return task;
  if (task.status === 'failed' && task.error === RESTART_INTERRUPTED_ERROR) return task;
  return null;
}

function isNonTerminalStatus(status) {
  return !TERMINAL_STREAM_TASK_STATUSES.has(status);
}

// 并发创建同 sessionId 任务时，旧的非终态任务被新 gen 取代（supersede），
// 仅记录可观测性日志，不在此处触碰 SSE。
//
// 关键：SSE 客户端的收尾（emit `aborted` → end response）由 chat.js 的
// runStreamLifecycle single-flight 独占（新流 abort 旧 controller，旧 lifecycle
// 负责写出中断事件并结束自己的响应）。store 若在这里抢先 closeSessionStreamSse，
// 会在旧 lifecycle 写出 `aborted` 之前强行 end 响应，与中断契约抢跑并导致客户端挂死。
// 旧 DB 行随后被新任务的 upsert（session_id 唯一键）原子替换，不会再被恢复链路命中，
// 因此 store 无需、也不应主动断开旧 SSE。
function supersedePriorTask(sessionId, nextGen) {
  const prior = tasks.get(sessionId) ?? getSessionStreamTask(sessionId);
  if (prior && isNonTerminalStatus(prior.status)) {
    log.info(
      `SUPERSEDE ${formatMeta({
        session: sessionId.slice(0, 8),
        priorId: prior.id,
        priorStatus: prior.status,
        gen: nextGen,
      })}`,
    );
  }
}

export function createSessionStreamTask({
  sessionId,
  mode,
  messages,
  continuingMessageId = null,
  candidate = false,
}) {
  const now = Date.now();
  const priorGen = tasks.get(sessionId)?.gen ?? getSessionStreamTask(sessionId)?.gen ?? 0;
  const gen = priorGen + 1;
  supersedePriorTask(sessionId, gen);
  const task = {
    id: `${candidate ? 'candidate' : 'stream'}-${randomUUID().slice(0, 8)}`,
    gen,
    sessionId,
    mode,
    status: 'streaming',
    messages: Array.isArray(messages) ? messages : [],
    streamingText: '',
    continuingMessageId,
    continuingText: '',
    options: [],
    activatedEntries: [],
    createdAt: now,
    updatedAt: now,
  };
  // 先持久化成功，再提交到内存（persist-then-commit / CAS 风格）：
  // upsert 以 session_id 为唯一键，会原子地用新任务行替换旧任务行；
  // 若持久化抛错，则保留旧内存指针不变，避免内存与 DB 分裂。
  persist(task);
  tasks.set(sessionId, task);
  cancelProgressFlush(sessionId);
  return task;
}

export function attachSessionStreamSse(sessionId, taskId, res) {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders?.();
  let set = sseClients.get(sessionId);
  if (!set) {
    set = new Set();
    sseClients.set(sessionId, set);
  }
  const entry = { res, taskId: taskId ?? null };
  set.add(entry);
  res.on('close', () => {
    set.delete(entry);
    if (set.size === 0) sseClients.delete(sessionId);
  });
}

export function writeSessionStreamSse(res, payload) {
  writeSse(res, payload);
}

export function closeSessionStreamSse(sessionId, taskId) {
  const set = sseClients.get(sessionId);
  if (!set) return;
  for (const entry of [...set]) {
    if (taskId && entry.taskId !== taskId) continue;
    try {
      if (!entry.res.writableEnded) entry.res.end();
    } catch {
      // ignore
    }
    set.delete(entry);
  }
  if (set.size === 0) sseClients.delete(sessionId);
}

function applyAssistantToMessages(task, assistant) {
  if (!assistant) return;
  if (task.continuingMessageId) {
    task.messages = task.messages.map((msg) =>
      msg.id === task.continuingMessageId ? { ...msg, ...assistant } : msg,
    );
    return;
  }
  task.messages = [...task.messages, assistant];
}

function applyEvent(task, payload) {
  if (!task || !payload) return;
  if (payload.delta !== undefined) {
    if (task.continuingMessageId) {
      task.continuingText += payload.delta;
    } else {
      task.streamingText += payload.delta;
    }
    task.updatedAt = Date.now();
    scheduleProgressFlush(task);
    return;
  }
  let changed = false;
  switch (payload.type) {
    case 'entries_activated':
      task.activatedEntries = Array.isArray(payload.entries) ? payload.entries : [];
      changed = true;
      break;
    case 'dice_rolled':
      if (!payload.messageId) break;
      task.messages = task.messages.map((msg) => (msg.id === payload.messageId ? { ...msg, dice_rolls: payload.dice } : msg));
      changed = true;
      break;
    case 'error':
      task.status = 'failed';
      task.error = payload.error || 'stream failed';
      changed = true;
      break;
    default:
      break;
  }
  if (payload.done === true) {
    task.status = 'postprocessing';
    task.streamingText = '';
    task.continuingText = '';
    task.options = Array.isArray(payload.options) ? payload.options : [];
    applyAssistantToMessages(task, payload.assistant ?? null);
    task.continuingMessageId = null;
    delete task.error;
    changed = true;
  } else if (payload.aborted === true) {
    task.status = 'cancelled';
    task.streamingText = '';
    task.continuingText = '';
    task.options = [];
    applyAssistantToMessages(task, payload.assistant ?? null);
    task.continuingMessageId = null;
    changed = true;
  }
  if (!changed) return;
  touch(task);
  persist(task);
}

export function emitSessionStreamEvent(sessionId, payload, { taskId } = {}) {
  const task = tasks.get(sessionId);
  if (task && (!taskId || task.id === taskId)) {
    applyEvent(task, payload);
  }
  const set = sseClients.get(sessionId);
  if (!set) return;
  for (const entry of [...set]) {
    if (taskId && entry.taskId !== taskId) continue;
    try {
      if (!entry.res.writableEnded) writeSse(entry.res, payload);
    } catch {
      set.delete(entry);
    }
  }
}

const TERMINAL_EVICTION_DELAY_MS = 60_000;

function isRestartInterrupted(task) {
  return task.status === 'failed' && task.error === RESTART_INTERRUPTED_ERROR;
}

function scheduleEviction(sessionId) {
  setTimeout(() => {
    const current = tasks.get(sessionId);
    if (!current || !TERMINAL_STREAM_TASK_STATUSES.has(current.status)) return;
    tasks.delete(sessionId);
    // 终态行运行期同步删除，表不随会话数无限增长；restart 中断残留行保留
    // （recover 链路按 error=RESTART_INTERRUPTED_ERROR 找回，驱逐内存后走 DB fallback）。
    if (isRestartInterrupted(current)) return;
    try {
      deleteSessionStreamTask(sessionId);
    } catch (err) {
      log.error(`EVICT PURGE FAIL  ${formatMeta({ session: sessionId.slice(0, 8), msg: err?.message })}`);
    }
  }, TERMINAL_EVICTION_DELAY_MS).unref?.();
}

export function completeSessionStreamTask(sessionId, taskId) {
  const task = tasks.get(sessionId);
  if (!task) return;
  if (taskId && task.id !== taskId) return;
  task.status = 'completed';
  touch(task);
  persist(task);
  scheduleEviction(sessionId);
}

export function failSessionStreamTask(sessionId, error, taskId) {
  const task = tasks.get(sessionId);
  if (!task) return;
  if (taskId && task.id !== taskId) return;
  task.status = 'failed';
  task.error = error || 'stream failed';
  touch(task);
  persist(task);
  scheduleEviction(sessionId);
}

export const __testables = { tasks };
