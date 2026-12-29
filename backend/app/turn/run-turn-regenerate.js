import { getRegenerationOriginals, saveRegenerationOriginals } from '../../services/sessions.js';
import { getRegenerationTail } from '../../db/queries/messages.js';
import { createHttpError } from '../shared/http-error.js';
import { rollbackSession } from '../shared/rollback/rollback-session.js';
import { runTurnStream } from './run-turn-stream.js';

/** 重生成：先回滚到目标用户消息之后，再按新一轮生成走完整管线 */
export async function runTurnRegenerate({
  mode,
  sessionId,
  afterMessageId,
  emitSse,
  attachSse,
  activeStreams,
}) {
  const tail = getRegenerationTail(sessionId, afterMessageId);
  function checkTail() {
    if (activeStreams.has(sessionId) || !tail || getRegenerationTail(sessionId, afterMessageId) !== tail) {
      throw createHttpError(409, '会话已变更，请刷新后重试');
    }
  }
  const { stateRolledBack } = await rollbackSession(mode, sessionId, {
    cleanup: () => {
      checkTail();
      return mode.session.cleanupMessagesFrom(afterMessageId);
    },
    truncate: () => {
      checkTail();
      saveRegenerationOriginals(sessionId, afterMessageId);
      mode.session.deleteMessagesAfter(afterMessageId);
    },
  });
  let hasContent = false;
  return runTurnStream({
    mode,
    sessionId,
    emitSse(payload, opts) {
      emitSse(payload, opts);
      if (payload.delta) hasContent = true;
      if (hasContent || payload.assistant || !(payload.type === 'error' || payload.aborted || payload.done)) return;
      const originals = getRegenerationOriginals(sessionId, mode.id);
      if (originals) emitSse({
        type: 'regeneration_originals', originals,
        error: payload.error || (payload.aborted ? '已停止重新生成' : '未生成新内容'),
      }, opts);
    },
    attachSse,
    activeStreams,
    stateRolledBack,
  });
}
