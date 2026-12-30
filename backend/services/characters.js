import {
  createCharacter as dbCreateCharacter,
  getCharacterById as dbGetCharacterById,
  getCharactersByWorldId as dbGetCharactersByWorldId,
  getSessionIdsByCharacterId,
  updateCharacter as dbUpdateCharacter,
  deleteCharacter as dbDeleteCharacter,
  reorderCharacters as dbReorderCharacters,
} from '../db/queries/characters.js';
import { commitDeletion } from './cleanup-registrations.js';
import { runOnDelete } from '../utils/cleanup-hooks.js';
import { updateWithAvatarCleanup } from '../utils/file-cleanup.js';
import { getCharacterStateFieldsByWorldId } from '../db/queries/character-state-fields.js';
import { upsertCharacterStateValues } from '../db/queries/character-state-values.js';
import { createLogger, formatMeta } from '../utils/logger.js';

const log = createLogger('svc', 'green');

function getInitialValueJson(field) {
  return field.default_value ?? null;
}

export function createCharacter(data) {
  const character = dbCreateCharacter(data);
  // 根据所属世界的 character_state_fields 初始化角色状态值
  const fields = getCharacterStateFieldsByWorldId(character.world_id);
  upsertCharacterStateValues(fields.map((field) => ({
    characterId: character.id,
    fieldKey: field.field_key,
    defaultValueJson: getInitialValueJson(field),
  })));
  log.info(`character.create  ${formatMeta({ characterId: character.id, worldId: character.world_id, name: character.name })}`);
  return character;
}

export function getCharacterById(id) {
  return dbGetCharacterById(id);
}

export function getCharactersByWorldId(worldId) {
  return dbGetCharactersByWorldId(worldId);
}

export async function updateCharacter(id, patch) {
  const updated = await updateWithAvatarCleanup(
    patch,
    () => dbGetCharacterById(id)?.avatar_path,
    () => dbUpdateCharacter(id, patch),
  );
  if (updated) {
    log.info(`character.update  ${formatMeta({ characterId: id, worldId: updated.world_id, fields: Object.keys(patch) })}`);
  }
  return updated;
}

export async function deleteCharacter(id) {
  const existing = dbGetCharacterById(id);
  const result = await commitDeletion(
    () => ({ sessions: new Set(getSessionIdsByCharacterId(id)), avatar: existing?.avatar_path }),
    () => dbDeleteCharacter(id),
  );
  if (result.changes) await runOnDelete('character', id);
  log.info(`character.delete  ${formatMeta({ characterId: id, worldId: existing?.world_id, name: existing?.name })}`);
  return result;
}

export function reorderCharacters(items) {
  return dbReorderCharacters(items);
}
