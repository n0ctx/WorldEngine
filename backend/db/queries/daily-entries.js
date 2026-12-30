/**
 * daily-entries.js — daily_entries 表的全部 DB 操作
 *
 * 对外暴露：
 *   upsertDailyEntry(data) → record
 *   getDailyEntriesBySessionId(sessionId) → entries[]（按 date_str ASC）
 *   getDailyEntriesAfterRound(sessionId, roundIndex) → entries[]
 *   deleteDailyEntriesAfterRound(sessionId, roundIndex) → void
 *   deleteDailyEntriesBySessionIds(sessionIds) → void
 *   getSessionIdsByWorldId(worldId) — 已在 characters.js，此处不重复
 */

import { randomUUID } from 'node:crypto';
import db from '../index.js';
import { purgeVersionDiaries } from './story-versions.js';

/**
 * 新建或覆盖一条日记条目（按 session_id + date_str UPSERT）
 */
export function upsertDailyEntry({ session_id, date_str, date_display, summary, triggered_by_round_index, body = null }) {
  const now = Date.now();
  const existing = db.prepare(
    'SELECT id FROM daily_entries WHERE session_id = ? AND date_str = ?'
  ).get(session_id, date_str);

  if (existing) {
    db.prepare(`
      UPDATE daily_entries
      SET date_display = ?, summary = ?, triggered_by_round_index = ?, created_at = ?, body = ?
      WHERE id = ?
    `).run(date_display, summary, triggered_by_round_index ?? null, now, body, existing.id);
    return db.prepare('SELECT * FROM daily_entries WHERE id = ?').get(existing.id);
  }

  const id = randomUUID();
  db.prepare(`
    INSERT INTO daily_entries (id, session_id, date_str, date_display, summary, triggered_by_round_index, created_at, body)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, session_id, date_str, date_display, summary, triggered_by_round_index ?? null, now, body);
  return db.prepare('SELECT * FROM daily_entries WHERE id = ?').get(id);
}

/**
 * 获取某会话所有日记条目，按 date_str ASC
 */
export function captureDiaryBodies(rows) {
  if (!rows.length) return;
  db.prepare(`UPDATE daily_entries SET body = entry.value FROM json_each(?) AS entry
    WHERE daily_entries.id=entry.key AND body IS NULL`).run(JSON.stringify(Object.fromEntries(rows)));
}

export function getDiaryBody(sessionId, date) {
  return db.prepare('SELECT body FROM daily_entries WHERE session_id=? AND date_str=?').get(sessionId, date);
}

export function getDailyEntriesBySessionId(sessionId) {
  return db.prepare(
    'SELECT * FROM daily_entries WHERE session_id = ? ORDER BY date_str ASC'
  ).all(sessionId);
}

/**
 * 获取触发轮次 >= roundIndex 的日记条目（用于删除/regenerate 时定位需清理的记录）
 */
export function getDailyEntriesAfterRound(sessionId, roundIndex) {
  return db.prepare(
    'SELECT * FROM daily_entries WHERE session_id = ? AND triggered_by_round_index >= ?'
  ).all(sessionId, roundIndex);
}

/**
 * 删除触发轮次 >= roundIndex 的日记条目
 */
export function deleteDailyEntriesAfterRound(sessionId, roundIndex) {
  db.prepare(
    'DELETE FROM daily_entries WHERE session_id = ? AND triggered_by_round_index >= ?'
  ).run(sessionId, roundIndex);
}

/**
 * 删除多个会话的所有日记条目
 * @param {string[]} sessionIds
 */
export function deleteDailyEntriesBySessionIds(sessionIds) {
  if (!sessionIds.length) return;
  db.transaction(() => {
    purgeVersionDiaries(sessionIds);
    db.prepare('DELETE FROM daily_entries WHERE session_id IN (SELECT value FROM json_each(?))')
      .run(JSON.stringify(sessionIds));
  })();
}
