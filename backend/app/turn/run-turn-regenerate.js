import { getRegenerationTail, updateMessageNextOptions, getRegenerationOriginals } from '../../db/queries/messages.js';
import { inStoryView } from '../../db/queries/story-view.js';
import { getKeywordActiveState, setKeywordActiveState } from '../../db/queries/session-active-entries.js';
import { getContextState, saveContextState } from '../../db/queries/context-blocks.js';
import { commitStory } from '../../services/story-versions.js';
import { rewindStory } from '../shared/rollback/rollback-session.js';
import { buildTurnContext } from './build-turn-context.js';
import { runTurnStream } from './run-turn-stream.js';
import { stripThinkBlocksFromText } from '../../utils/turn-dialogue.js';
import { ALL_MESSAGES_LIMIT } from '../../utils/constants.js';

export async function runTurnRegenerate({ mode, sessionId, afterMessageId, ...io }) {
  const messages = mode.session.getMessages(sessionId, ALL_MESSAGES_LIMIT, 0);
  const index = messages.findIndex(m => m.id === afterMessageId && m.role === 'user');
  if (index < 0) throw new Error('原问题不存在');
  // 此时只有用户问题，没有旧回答，无须生成重复存档。
  if (index === messages.length - 1 && !getRegenerationOriginals(sessionId, mode.id)) return runTurnStream({ mode, sessionId, ...io });

  const truncate = () => mode.session.deleteMessagesAfter(afterMessageId);
  const prefix = messages.slice(0, index + 1);
  const rewind = () => rewindStory(mode, sessionId, { truncate, prefix });
  const candidate = {
    messages: prefix,
    async prepare(options) {
      return inStoryView(sessionId, async () => {
        rewind();
        const prompt = await buildTurnContext(mode.id, sessionId, { ...options, prefix });
        candidate.keywords = getKeywordActiveState(sessionId);
        candidate.context = getContextState(sessionId);
        return prompt;
      });
    },
    save(data, options) {
      if (candidate.signal.aborted || !stripThinkBlocksFromText(data.content).trim()) {
        throw new Error('未生成有效正文，原稿已保留');
      }
      return commitStory(sessionId, { reason: '重新生成前', streaming: true }, () => {
        if (getRegenerationTail(sessionId, afterMessageId) !== messages.at(-1).id) {
          throw new Error('故事已变更，未替换原文');
        }
        rewind();
        setKeywordActiveState(sessionId, candidate.keywords);
        saveContextState(sessionId, candidate.context);
        const assistant = mode.session.createMessage(data);
        if (options.length) updateMessageNextOptions(assistant.id, options);
        return assistant;
      });
    },
  };
  return runTurnStream({ mode, sessionId, ...io, candidate });
}
