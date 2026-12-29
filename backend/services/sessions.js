import {
  createSession as dbCreateSession,
  getSessionById as dbGetSessionById,
  getSessionsByCharacterId as dbGetSessionsByCharacterId,
  getLatestChatSessionByWorldId as dbGetLatestChatSessionByWorldId,
  getLatestSessionByWorldId as dbGetLatestSessionByWorldId,
  getSessionsByWorldId as dbGetSessionsByWorldId,
  updateSessionTitle as dbUpdateSessionTitle,
  touchSession as dbTouchSession,
  deleteSession as dbDeleteSession,
} from '../db/queries/sessions.js';
import { getActivePersonaIdByWorldId, getPersonaByWorldId } from '../db/queries/personas.js';
import { getWorldById } from '../db/queries/worlds.js';
import { applyTemplateVars } from '../utils/template-vars.js';

import {
  createMessage as dbCreateMessage,
  getMessageById as dbGetMessageById,
  getMessagesBySessionId as dbGetMessagesBySessionId,
  updateMessageContent as dbUpdateMessageContent,
  deleteMessagesAfter as dbDeleteMessagesAfter,
  deleteMessage as dbDeleteMessage,
  deleteAllMessagesBySessionId as dbDeleteAllMessagesBySessionId,
  getMessageIdsAfter,
  getMessageIdsBySessionId,
} from '../db/queries/messages.js';
import { runOnDelete } from '../utils/cleanup-hooks.js';

import { getCharacterById } from '../db/queries/characters.js';
import { resolveBaseEntities } from '../memory/state-update-context.js';
import { getConfig } from './config.js';
import { createLogger, formatMeta } from '../utils/logger.js';

const log = createLogger('svc', 'green');

/**
 * 创建会话：建好玩家与主角色的状态记忆实体（带入档案初始值）；若角色有 first_message 则自动插入开场白。
 * 开场白作为普通消息落库，之后原样进入展示与提示词历史，所以模板变量在此处替换。
 */
export function createSession(characterId) {
  const character = getCharacterById(characterId);
  const config = getConfig();
  const diaryChat = config.diary?.chat;
  const diary_date_mode = diaryChat?.enabled ? (diaryChat.date_mode ?? 'virtual') : null;
  const session = dbCreateSession(characterId, { diary_date_mode });
  // 开局就建好玩家与主角色实体并带入档案初始值，不等第一轮状态整理
  if (character) {
    resolveBaseEntities({ session, worldId: character.world_id, sessionId: session.id, round: 0, characters: [character], isWriting: false });
  }

  if (character && character.first_message) {
    dbCreateMessage({
      session_id: session.id,
      role: 'assistant',
      content: applyTemplateVars(character.first_message, {
        user: getPersonaByWorldId(character.world_id)?.name ?? '',
        char: character.name,
        world: getWorldById(character.world_id)?.name ?? '',
      }),
      created_at: session.created_at,
    });
  }

  log.info(`session.create  ${formatMeta({ sessionId: session.id, characterId, worldId: character?.world_id })}`);
  return session;
}

export function getSessionById(id) {
  return dbGetSessionById(id);
}

export function getSessionsByCharacterId(characterId, limit, offset) {
  return dbGetSessionsByCharacterId(characterId, limit, offset);
}

export function getLatestChatSessionByWorldId(worldId) {
  return dbGetLatestChatSessionByWorldId(worldId);
}

export function getLatestSessionByWorldId(worldId) {
  return dbGetLatestSessionByWorldId(worldId);
}

/**
 * 世界时间线：writing 会话按当前激活的 persona 过滤（与写作页会话列表口径一致），
 * chat 会话不受影响。
 */
export function getSessionsByWorldId(worldId, limit) {
  const activePersonaId = getActivePersonaIdByWorldId(worldId) ?? null;
  return dbGetSessionsByWorldId(worldId, limit, activePersonaId);
}

export function updateSessionTitle(id, title) {
  return dbUpdateSessionTitle(id, title);
}

export function touchSession(id) {
  return dbTouchSession(id);
}

export async function deleteSession(id) {
  await runOnDelete('session', id);
  const result = dbDeleteSession(id);
  log.info(`session.delete  ${formatMeta({ sessionId: id })}`);
  return result;
}

// ── 消息 ──

export function createMessage(data) {
  const msg = dbCreateMessage(data);
  // 更新会话的 updated_at
  dbTouchSession(data.session_id);
  return msg;
}

export function getMessageById(id) {
  return dbGetMessageById(id);
}

export { saveRegenerationOriginals, getRegenerationOriginals } from '../db/queries/messages.js';

export function getMessagesBySessionId(sessionId, limit, offset) {
  return dbGetMessagesBySessionId(sessionId, limit, offset);
}

/**
 * 截断消息前清理将被删除消息的附件等外部资源：messageId 之后的消息，inclusive 时连同它本身。
 * 下面三个截断函数只删数据库行，由会话回滚放进同一事务执行，调用前须先清理。
 */
export async function cleanupMessagesFrom(messageId, { inclusive = false } = {}) {
  const ids = getMessageIdsAfter(messageId);
  if (inclusive) ids.unshift(messageId);
  for (const mid of ids) {
    await runOnDelete('message', mid);
  }
}

/**
 * 编辑消息：更新 content 并删除之后的所有消息
 */
export function updateMessageAndDeleteAfter(id, content) {
  const updated = dbUpdateMessageContent(id, content);
  deleteMessagesAfter(id);
  log.info(`message.edit_and_truncate  ${formatMeta({ messageId: id, sessionId: updated?.session_id })}`);
  return updated;
}

export function deleteMessage(id) {
  const result = dbDeleteMessage(id);
  log.info(`message.delete  ${formatMeta({ messageId: id })}`);
  return result;
}

export function deleteMessagesAfter(messageId) {
  const result = dbDeleteMessagesAfter(messageId);
  log.info(`message.delete_after  ${formatMeta({ messageId, count: result.changes })}`);
  return result;
}

export async function deleteAllMessagesBySessionId(sessionId) {
  const ids = getMessageIdsBySessionId(sessionId);
  for (const mid of ids) {
    await runOnDelete('message', mid);
  }
  const result = dbDeleteAllMessagesBySessionId(sessionId);
  log.info(`message.delete_all  ${formatMeta({ sessionId, count: ids.length })}`);
  return result;
}

