/**
 * 会话状态值路由（会话级隔离）
 *
 *   GET    /api/sessions/:sessionId/state-values
 *     — 返回 { world: [...], persona: [...], character: [...], rejections }
 *       每项结构与 getWorldStateValuesWithFields 兼容，effective_value_json 已合并会话 runtime；
 *       rejections 为最近一次状态整理没写入的改动 { round_index, items: [{ summary, reason }] }，无记录时为 null
 *
 *   DELETE /api/sessions/:sessionId/world-state-values
 *   DELETE /api/sessions/:sessionId/persona-state-values
 *   DELETE /api/sessions/:sessionId/character-state-values
 *     — 清空该会话对应类型的运行时状态
 *
 *   GET    /api/sessions/:sessionId/characters/:characterId/state-values
 *   DELETE /api/sessions/:sessionId/characters/:characterId/state-values
 *     — 单角色会话状态值查询 / 重置
 */

import { Router } from 'express';
import { manualStoryWriter } from '../app/shared/http/story-handlers.js';
import { getSessionById } from '../db/queries/sessions.js';
import { assertExists } from '../utils/route-helpers.js';
import { getCharacterById } from '../db/queries/characters.js';
import { getLatestStateUpdateRejections } from '../db/queries/state-memory.js';
import {
  getSessionWorldStateValues,
  getSessionPersonaStateValues,
  getSessionCharacterStateValues,
  getSingleCharacterSessionStateValues,
  getCharacterStateValuesAfterReset,
} from '../db/queries/session-state-values.js';
import {
  clearSessionCharacterStateValues,
  clearSessionPersonaStateValues,
  clearSessionWorldStateValues,
  clearSingleCharacterSessionStateValues,
  upsertSessionCharacterStateValue,
  upsertSessionPersonaStateValue,
  upsertSessionWorldStateValue,
} from '../services/session-state-values.js';
import { createLogger, formatMeta } from '../utils/logger.js';

const router = Router();
const log = createLogger('session-state-values', 'cyan');

function resolveSessionWorldId(session) {
  return session.world_id ?? getCharacterById(session.character_id)?.world_id;
}

/** 世界 / 玩家两层的会话运行时值 PATCH：两者都按会话所属世界写入 */
function patchWorldScopedValue(upsert) {
  return manualStoryWriter((req, res) => {
    const { sessionId, fieldKey } = req.params;
    const session = getSessionById(sessionId);
    if (!assertExists(res, session, '会话不存在')) return;
    const worldId = resolveSessionWorldId(session);
    if (!worldId) {
      log.warn(`session-state-values.bad_request ${formatMeta({ method: req.method, path: req.path, reason: '无法确定 worldId' })}`);
      return res.status(400).json({ error: '无法确定 worldId' });
    }
    const { value_json } = req.body;
    upsert(sessionId, worldId, fieldKey, value_json ?? null);
    res.json({ ok: true });
  });
}

function clearSessionValues(clear) {
  return manualStoryWriter((req, res) => {
    const { sessionId } = req.params;
    const session = getSessionById(sessionId);
    if (!assertExists(res, session, '会话不存在')) return;
    clear(sessionId);
    res.json({ success: true });
  });
}

// ── GET /api/sessions/:sessionId/state-values ─────────────────────

router.get('/:sessionId/state-values', (req, res) => {
  const { sessionId } = req.params;
  const session = getSessionById(sessionId);
  if (!assertExists(res, session, '会话不存在')) return;

  const worldId = resolveSessionWorldId(session);
  if (!worldId) return res.json({ world: [], persona: [], character: [], rejections: null });

  // 写作模式没有固定角色身份（角色由状态记忆实体单独管理），返回空 character 段；
  // 对话模式取绑定角色
  const characterIds = session.character_id ? [session.character_id] : [];

  const world = getSessionWorldStateValues(sessionId, worldId);
  const persona = getSessionPersonaStateValues(sessionId, worldId);
  const character = getSessionCharacterStateValues(sessionId, worldId, characterIds);

  const rejections = getLatestStateUpdateRejections(sessionId);

  res.json({ world, persona, character, rejections });
});

// ── PATCH /api/sessions/:sessionId/world-state-values/:fieldKey ───

router.patch('/:sessionId/world-state-values/:fieldKey', patchWorldScopedValue(upsertSessionWorldStateValue));

// ── PATCH /api/sessions/:sessionId/persona-state-values/:fieldKey ─

router.patch('/:sessionId/persona-state-values/:fieldKey', patchWorldScopedValue(upsertSessionPersonaStateValue));

// ── PATCH /api/sessions/:sessionId/character-state-values/:characterId/:fieldKey

router.patch('/:sessionId/character-state-values/:characterId/:fieldKey', manualStoryWriter((req, res) => {
  const { sessionId, characterId, fieldKey } = req.params;
  const session = getSessionById(sessionId);
  if (!assertExists(res, session, '会话不存在')) return;
  const { value_json } = req.body;
  upsertSessionCharacterStateValue(sessionId, characterId, fieldKey, value_json ?? null);
  res.json({ ok: true });
}));

// ── DELETE /api/sessions/:sessionId/world-state-values ────────────

router.delete('/:sessionId/world-state-values', clearSessionValues(clearSessionWorldStateValues));

// ── DELETE /api/sessions/:sessionId/persona-state-values ──────────

router.delete('/:sessionId/persona-state-values', clearSessionValues(clearSessionPersonaStateValues));

// ── DELETE /api/sessions/:sessionId/character-state-values ────────

router.delete('/:sessionId/character-state-values', clearSessionValues(clearSessionCharacterStateValues));

// ── GET /api/sessions/:sessionId/characters/:characterId/state-values ─

router.get('/:sessionId/characters/:characterId/state-values', (req, res) => {
  const { sessionId, characterId } = req.params;
  const charObj = getCharacterById(characterId);
  if (!assertExists(res, charObj, '角色不存在')) return;

  res.json(getSingleCharacterSessionStateValues(sessionId, characterId, charObj.world_id));
});

// ── DELETE /api/sessions/:sessionId/characters/:characterId/state-values

router.delete('/:sessionId/characters/:characterId/state-values', manualStoryWriter((req, res) => {
  const { sessionId, characterId } = req.params;
  clearSingleCharacterSessionStateValues(sessionId, characterId);

  const charObj = getCharacterById(characterId);
  if (!charObj) return res.json([]);

  res.json(getCharacterStateValuesAfterReset(characterId, charObj.world_id));
}));

export default router;
