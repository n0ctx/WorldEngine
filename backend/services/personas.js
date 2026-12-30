import {
  getPersonasByWorldId,
  getPersonaById,
  getPersonaForSession,
  createPersona as dbCreatePersona,
  updatePersonaById,
  deletePersonaById,
  setActivePersona,
  upsertPersona,
  reorderPersonas as dbReorderPersonas,
} from '../db/queries/personas.js';
import { getWritingSessionIdsByPersonaId, deleteWritingSessionsByPersonaId } from '../db/queries/sessions.js';
import { updateWithAvatarCleanup } from '../utils/file-cleanup.js';
import { createLogger, formatMeta } from '../utils/logger.js';
import { commitDeletion } from './cleanup-registrations.js';

const log = createLogger('svc', 'green');

/** 获取激活的 persona，不存在则创建空 persona（兼容旧接口） */
export function getOrCreatePersona(worldId, session) {
  const existing = getPersonaForSession(session, worldId);
  if (existing || session?.persona_id) return existing;
  return upsertPersona(worldId, {});
}

/** 获取世界下所有 persona 列表（含 is_active） */
export function listPersonas(worldId) {
  // 确保至少有一条 persona
  getOrCreatePersona(worldId);
  return getPersonasByWorldId(worldId);
}

/** 创建新 persona */
export function createPersona(worldId, data) {
  const persona = dbCreatePersona(worldId, data);
  log.info(`persona.create  ${formatMeta({ worldId, personaId: persona.id, name: persona.name })}`);
  return persona;
}

/** 按 id 更新 persona，处理旧头像文件清理 */
export async function updatePersonaByIdService(id, patch) {
  const persona = await updateWithAvatarCleanup(
    patch,
    () => getPersonaById(id)?.avatar_path,
    () => updatePersonaById(id, patch),
  );
  if (persona) {
    log.info(`persona.update  ${formatMeta({ personaId: id, worldId: persona.world_id, fields: Object.keys(patch) })}`);
  }
  return persona;
}

/** 兼容旧接口：通过 worldId 更新 active persona */
export async function updatePersona(worldId, patch) {
  const persona = getOrCreatePersona(worldId);
  return updatePersonaByIdService(persona.id, patch);
}

// 最后一张卡的检查、选择状态和全部写作会话在同一事务中提交。
export async function deletePersonaService(id) {
  const persona = getPersonaById(id);
  if (!persona) throw new Error('玩家卡不存在');
  await commitDeletion(
    () => ({
      sessions: new Set(getWritingSessionIdsByPersonaId(id).map(row => row.id)),
      avatar: persona.avatar_path,
    }),
    () => {
      deleteWritingSessionsByPersonaId(id);
      return deletePersonaById(id);
    },
  );
  log.info(`persona.delete  ${formatMeta({ personaId: id, worldId: persona.world_id, name: persona.name })}`);
}

/** 设置激活 persona */
export function activatePersona(worldId, personaId) {
  const persona = getPersonaById(personaId);
  if (!persona || persona.world_id !== worldId) throw new Error('玩家卡不属于该世界');
  setActivePersona(worldId, personaId);
  log.info(`persona.activate  ${formatMeta({ worldId, personaId })}`);
  return getPersonasByWorldId(worldId);
}

export function reorderPersonas(items) {
  return dbReorderPersonas(items);
}
