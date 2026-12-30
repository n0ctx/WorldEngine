import { activeStreams } from '../../../services/chat.js';
import { getMessageById } from '../../../services/sessions.js';
import { listVersions, commitStory, switchStory } from '../../../services/story-versions.js';
import { rewindStory } from '../rollback/rollback-session.js';
import { isQueueBusy, waitForQueueIdle } from '../../../utils/async-queue.js';

// 普通发送仍可打断前一次发送；改写期间禁止交错写入。锁覆盖等待队列和保存前的异步钩子。
const writers = new Map();
export function storyWriter(action, { send = false, manual = false, identify = req => req.params.sessionId } = {}) {
  return async (req, res) => {
    const id = identify(req);
    // 请求体中的 [id] 可被 SQLite 绑定为同一个 id，但不是同一个 Map 键。
    if (id != null && typeof id !== 'string') return res.status(400).json({ error: '会话 ID 必须是字符串' });
    if (!id) return action(req, res);
    const current = writers.get(id) ?? new Set();
    const conflict = send ? [...current].some(ticket => !ticket.send) : current.size || activeStreams.has(id);
    // 手动编辑不能排到后台任务之后，以免将旧页面上的修改写入新的故事状态。
    if (conflict || (manual && isQueueBusy(id))) {
      return res.status(409).json({ error: '故事正在更新，请稍后重试' });
    }
    const ticket = { send };
    current.add(ticket);
    writers.set(id, current);
    try {
      if (!send && !manual) await waitForQueueIdle(id);
      return await action(req, res);
    } finally {
      current.delete(ticket);
      if (!current.size) writers.delete(id);
    }
  };
}

export function manualStoryWriter(action) {
  return storyWriter(action, { manual: true });
}

export function storyHandlers(mode, resolveSession) {
  function resolve(req, res) {
    const session = resolveSession(req, res);
    if (!session) return null;
    if (session.mode === mode.id) return session.id;
    res.status(404).json({ error: '会话不存在' });
    return null;
  }
  return {
    versions(req, res) {
      const id = resolve(req, res);
      if (id) res.json({ versions: listVersions(id) });
    },
    fork: storyWriter((req, res) => {
      const id = resolve(req, res);
      if (!id) return;
      const { messageId, label } = req.body ?? {};
      if (typeof messageId !== 'string' || getMessageById(messageId)?.session_id !== id) {
        return res.status(404).json({ error: '分支起点不存在' });
      }
      if (label != null && (typeof label !== 'string' || label.trim().length > 60)) {
        return res.status(400).json({ error: '名称不能超过 60 字' });
      }
      commitStory(id, { label: label?.trim(), reason: '分支前' }, () => rewindStory(mode, id, {
        truncate: () => mode.session.deleteMessagesAfter(messageId),
      }));
      res.json({ ok: true });
    }),
    switchVersion: storyWriter((req, res) => {
      const id = resolve(req, res);
      if (!id) return;
      if (!switchStory(id, req.body?.versionId)) return res.status(404).json({ error: '版本不存在或已切换' });
      res.json({ ok: true });
    }),
  };
}
