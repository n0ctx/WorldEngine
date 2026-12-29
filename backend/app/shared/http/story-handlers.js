import { activeStreams } from '../../../services/chat.js';
import { getMessageById } from '../../../services/sessions.js';
import { listVersions, commitStory, switchStory } from '../../../services/story-versions.js';
import { clearStoryStream } from '../../../services/session-stream-task-store.js';
import { rewindStory } from '../rollback/rollback-session.js';
import { waitForQueueIdle } from '../../../utils/async-queue.js';

// 普通发送仍可打断前一次发送；改写期间禁止交错写入。锁覆盖等待队列和保存前的异步钩子。
const writers = new Map();
export function storyWriter(action, { send = false, identify = req => req.params.sessionId } = {}) {
  return async (req, res) => {
    const id = identify(req);
    if (!id) return action(req, res);
    const current = writers.get(id);
    if ((current && !(send && current.send)) || (!send && activeStreams.has(id))) {
      return res.status(409).json({ error: '故事正在更新，请稍后重试' });
    }
    const ticket = { send };
    writers.set(id, ticket);
    try {
      if (!send) await waitForQueueIdle(id);
      return await action(req, res);
    } finally {
      if (writers.get(id) === ticket) writers.delete(id);
    }
  };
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
      clearStoryStream(id);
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
