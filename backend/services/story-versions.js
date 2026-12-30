import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT } from '../utils/data-dir.js';
import { groupIntoChapters } from '../utils/chapter-detector.js';
import { getEffectiveChapterTurnSize } from './config.js';
import { trimChapterTitles } from '../db/queries/chapter-titles.js';
import { getKeywordActiveState, setKeywordActiveState } from '../db/queries/session-active-entries.js';
import { getSessionById, setStoryLabel } from '../db/queries/sessions.js';
import { getDailyEntriesBySessionId, captureDiaryBodies } from '../db/queries/daily-entries.js';
import { saveVersion, restoreVersion, listVersions } from '../db/queries/story-versions.js';
import { withSessionStateTransaction } from '../db/queries/session-state-batch.js';
import { deleteSessionStreamTask } from '../db/queries/session-stream-tasks.js';
import { clearStoryStream } from './session-stream-task-store.js';
import { deleteDiaryFile } from '../memory/diary-generator.js';

export { listVersions };

export function trimFutureMetadata(sessionId, mode, messages, keptRounds) {
  if (mode === 'writing') {
    trimChapterTitles(sessionId, groupIntoChapters(messages, getEffectiveChapterTurnSize(mode)).length);
  }
  const entries = Object.entries(getKeywordActiveState(sessionId));
  const kept = entries.filter(([, state]) => state?.round <= keptRounds);
  if (kept.length !== entries.length) setKeywordActiveState(sessionId, Object.fromEntries(kept));
}

function captureLegacyDiaries(sessionId, entries) {
  const rows = [];
  for (const entry of entries) {
    if (entry.body != null || !/^[\w-]+$/.test(sessionId) || !/^[\d-]+$/.test(entry.date_str)) continue;
    const file = path.join(DATA_ROOT, 'daily', sessionId, entry.date_str + '.md');
    if (fs.existsSync(file)) rows.push([entry.id, fs.readFileSync(file, 'utf8')]);
  }
  captureDiaryBodies(rows);
}

// 旧版本、改写和新稿在一次短事务内提交。失败不需要补偿操作，也不保留半份存档。
export function commitStory(sessionId, { label, reason, switching = false, streaming = false }, change) {
  const entries = getDailyEntriesBySessionId(sessionId);
  const result = withSessionStateTransaction(() => {
    const session = getSessionById(sessionId);
    captureLegacyDiaries(sessionId, entries);
    saveVersion(sessionId, label || session.story_label || reason);
    if (!streaming) deleteSessionStreamTask(sessionId);
    if (!switching) setStoryLabel(sessionId, null);
    return change();
  });
  if (!streaming) clearStoryStream(sessionId);
  // 版本化后的正文以数据库为准；旧文件不能暴露给其它版本。
  releaseDiaryFiles(sessionId, entries.map(entry => entry.date_str));
  return result;
}

export function releaseDiaryFiles(sessionId, dates) {
  if (!/^[\w-]+$/.test(sessionId)) return;
  for (const date of dates) {
    if (/^[\d-]+$/.test(date)) deleteDiaryFile(sessionId, date);
  }
}

export function switchStory(sessionId, versionId) {
  if (!listVersions(sessionId).some(v => v.id === versionId)) return false;
  commitStory(sessionId, { switching: true, reason: '切换前' }, () => restoreVersion(sessionId, versionId));
  return true;
}
