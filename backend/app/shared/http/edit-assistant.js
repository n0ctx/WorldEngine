import { updateMessageContent } from '../../../db/queries/messages.js';
import { runPostGenTasks } from '../../../utils/post-gen-runner.js';
import { ALL_MESSAGES_LIMIT } from '../../../utils/constants.js';
import { formatMeta } from '../../../utils/logger.js';
import { runHook } from '../../../hooks/hook-registry.js';
import { buildTurnPostgenTasks } from '../postgen/build-turn-postgen-tasks.js';
import { commitStory } from '../../../services/story-versions.js';
import { rewindStory } from '../rollback/rollback-session.js';

export function createEditAssistantHandler({ mode, resolveSession, badRequest, log, logNs }) {
  return async (req, res) => {
    const { sessionId } = req.params;
    const { messageId, content } = req.body;

    if (!messageId || !content || typeof content !== 'string') {
      return badRequest(req, res, 'messageId and content are required');
    }
    if (!resolveSession(req, res)) return;

    const allMessages = mode.session.getMessages(sessionId, ALL_MESSAGES_LIMIT, 0);
    const lastMessage = allMessages.at(-1);
    // 目标必须是会话最后一条消息且为 assistant；末尾是失败残留的 user 消息时同样拒绝
    if (lastMessage?.id !== messageId || lastMessage?.role !== 'assistant') {
      log.warn(`${logNs}.edit_not_last ${formatMeta({ session: sessionId.slice(0, 8), messageId: messageId.slice(0, 8) })}`);
      return res.status(409).json({ error: 'only the last assistant message can be edited' });
    }

    const trimmedContent = content.trim();
    const hasTurn = allMessages.some(message => message.role === 'user');
    commitStory(sessionId, { reason: '编辑前' }, () => {
      updateMessageContent(messageId, trimmedContent);
      if (hasTurn) rewindStory(mode, sessionId, { redoLatestRound: true });
    });
    lastMessage.content = trimmedContent;
    await runHook('message:edited', { id: messageId, sessionId, content: trimmedContent });

    // 开场白（会话里还没有任何 user 消息）不构成一轮，只改内容
    if (!hasTurn) {
      return res.json({ success: true });
    }

    const { worldId, characterIds, session } = mode.resolveScope(sessionId);
    runPostGenTasks(
      sessionId,
      buildTurnPostgenTasks({
        mode,
        sessionId,
        worldId,
        characterIds,
        session,
        messages: allMessages,
        turnRecordOpts: { isUpdate: true },
        includeSessionTitle: false,
        includeChapterTitle: false,
      }),
      { sid: sessionId.slice(0, 8), emitSse: () => {} },
    );

    res.json({ success: true });
  };
}
