/**
 * daily-entries.js 路由
 *
 *   GET  /api/sessions/:sessionId/daily-entries
 *     → { items: [{ date_str, date_display, summary, triggered_by_round_index, created_at }] }
 *       按 date_str ASC
 *
 *   GET  /api/sessions/:sessionId/daily-entries/:dateStr
 *     → { content: "..." }  日记正文（读文件）
 */

import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { getSessionById } from '../db/queries/sessions.js';
import { getDailyEntriesBySessionId, getDiaryBody } from '../db/queries/daily-entries.js';
import { assertExists } from '../utils/route-helpers.js';
import { createLogger, formatMeta } from '../utils/logger.js';
import { DATA_ROOT } from '../utils/data-dir.js';

const router = Router();
const log = createLogger('daily-entries', 'cyan');

router.get('/:sessionId/daily-entries', (req, res) => {
  const { sessionId } = req.params;
  const session = getSessionById(sessionId);
  if (!assertExists(res, session, '会话不存在')) return;

  const items = getDailyEntriesBySessionId(sessionId).map((e) => ({
    date_str: e.date_str,
    date_display: e.date_display,
    summary: e.summary,
    triggered_by_round_index: e.triggered_by_round_index,
    created_at: e.created_at,
  }));

  res.json({ items });
});

router.get('/:sessionId/daily-entries/:dateStr', (req, res) => {
  const { sessionId, dateStr } = req.params;
  const session = getSessionById(sessionId);
  if (!assertExists(res, session, '会话不存在')) return;

  const entry = getDiaryBody(sessionId, dateStr);
  if (entry?.body != null) return res.json({ content: entry.body });
  if (!/^[\w-]+$/.test(sessionId) || !/^[\d-]+$/.test(dateStr)) return res.status(404).json({ error: '日记文件不存在' });
  const filePath = path.join(DATA_ROOT, 'daily', sessionId, `${dateStr}.md`);
  if (!fs.existsSync(filePath)) {
    log.warn(`daily-entries.not_found ${formatMeta({ method: req.method, path: req.path, id: `${sessionId}/${dateStr}` })}`);
    return res.status(404).json({ error: '日记文件不存在' });
  }

  const content = fs.readFileSync(filePath, 'utf-8');
  res.json({ content });
});

export default router;
