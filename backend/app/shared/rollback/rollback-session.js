import { commitMessageDeletion } from '../../../services/sessions.js';
import { releaseDiaryFiles, trimFutureMetadata } from '../../../services/story-versions.js';
import { deleteDailyEntriesAfterRound, getDailyEntriesAfterRound } from '../../../db/queries/daily-entries.js';
import {
  deleteTurnRecordsAfterRound,
  getLatestTurnRecordWithSnapshot,
} from '../../../db/queries/turn-records.js';
import { rollbackContextBlocks } from '../../../db/queries/context-blocks.js';
import { withSessionStateTransaction } from '../../../db/queries/session-state-batch.js';
import { rollbackStateMemory } from '../../../db/queries/state-memory.js';
import { clearPending, waitForQueueIdle } from '../../../utils/async-queue.js';
import { ALL_MESSAGES_LIMIT } from '../../../utils/constants.js';
import { formatMeta } from '../../../utils/logger.js';
import { restoreStateFromSnapshot } from '../../../memory/state-rollback.js';

/**
 * 回滚一个会话：等队列空闲后截断消息，再按剩余轮次截断轮次记录与压缩块，
 * 还原状态记忆（多版本表 + 实体字段值）/ 日记 / 状态快照。重生成、编辑消息、删除消息只在截断方式上不同。
 * 压缩块按建块轮次回退：在被撤销的轮次之后才建的块（哪怕只覆盖更早的原文）一律删除、被它吸收的子块重新在用，
 * 压缩视图因此与「只剩这些轮次时」完全一致，被撤销的剧情不会经由摘要留在上下文里。
 *
 * 截断消息与各项回滚在同一事务里，任何一步出错都整体撤销，消息与状态不会停在半途；
 * 附件和日记文件仅在事务提交后清理。
 *
 * 模式差异只剩「世界与角色怎么解析」，由 mode.resolveScope 吃掉。
 *
 * @param {{ fromId?: string, truncate?: () => void }} truncation - fromId 指定要删除的首条消息；
 *   truncate 只删改数据库行，必须同步。不截断消息时传空对象。
 * @param {{ redoLatestRound?: boolean }} [opts] - redoLatestRound 为 true 时，末尾即使是 AI 回复
 *   也把最后一轮算作待重做（续写、编辑最后一条 AI 回复要重做该轮）。
 */
export async function rollbackSession(mode, sessionId, { fromId, truncate }, { redoLatestRound = false } = {}) {
  const log = mode.log;
  const sid = sessionId.slice(0, 8);

  await waitForQueueIdle(sessionId);
  const rewind = () => rewindStory(mode, sessionId, { truncate, redoLatestRound });
  const { stateRolledBack, diaryDates } = fromId
    ? await commitMessageDeletion(sessionId, fromId, rewind)
    : rewind();

  clearPending(sessionId, 4);
  log.info(`QUEUE CLEAR  ${formatMeta({ session: sid, threshold: 4 })}`);

  releaseDiaryFiles(sessionId, diaryDates);

  return { stateRolledBack };
}

// 只改数据库，供临时视图和版本提交复用；不清理文件，不等待异步任务。
export function rewindStory(mode, sessionId, { truncate, redoLatestRound = false, prefix } = {}) {
  const log = mode.log;
  const sid = sessionId.slice(0, 8);
  return withSessionStateTransaction(() => {
    truncate?.();

    // 只保留已完成的轮次：末尾是用户消息（重生成 / 编辑）时该轮待重做，末尾是 AI 回复（删除消息后）时各轮都完整；
    // redoLatestRound 时末尾即使是 AI 回复也算最后一轮待重做
    const remaining = prefix ?? mode.session.getMessages(sessionId, ALL_MESSAGES_LIMIT, 0);
    const roundCount = remaining.filter((message) => message.role === 'user').length;
    const keptRounds = !redoLatestRound && remaining.at(-1)?.role === 'assistant'
      ? roundCount
      : Math.max(0, roundCount - 1);

    trimFutureMetadata(sessionId, mode.id, remaining, keptRounds);
    deleteTurnRecordsAfterRound(sessionId, keptRounds);
    rollbackContextBlocks(sessionId, keptRounds);
    log.info(`TURN-RECORD TRUNCATE  ${formatMeta({ session: sid, keepUntilRound: keptRounds })}`);

    rollbackStateMemory(sessionId, keptRounds);

    const dates = getDailyEntriesAfterRound(sessionId, keptRounds + 1).map((entry) => entry.date_str);
    deleteDailyEntriesAfterRound(sessionId, keptRounds + 1);

    const { worldId, characterIds, session } = mode.resolveScope(sessionId);
    if (!worldId) return { stateRolledBack: false, diaryDates: dates };

    // 优先用残留轮次快照；回滚到零残留（重生成首轮）时无轮次快照，
    // 退回首轮前基线（保住手动预设、丢弃被重生成轮次的污染）；二者皆无（老会话）才保留现状。
    const lastRecord = getLatestTurnRecordWithSnapshot(sessionId);
    const snapshotJson = lastRecord?.state_snapshot ?? session?.state_baseline_json;
    restoreStateFromSnapshot(sessionId, worldId, characterIds, snapshotJson ? JSON.parse(snapshotJson) : null);
    log.info(
      `STATE ROLLBACK  ${formatMeta({
        session: sid,
        hasSnapshot: !!lastRecord?.state_snapshot,
        fromBaseline: !lastRecord?.state_snapshot && !!snapshotJson,
      })}`
    );
    return { stateRolledBack: true, diaryDates: dates };
  });
}
