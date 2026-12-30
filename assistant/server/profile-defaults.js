// 角色卡 / 玩家卡的档案初始值：按中文标签或字段 key 定位，逐字段走编辑页同一套保存。

import { getEditableProfileFields, getProfileFieldDefinitions, parseProfileDefaults } from '../../backend/memory/state-memory-schema.js';
import { updateProfileDefault } from '../../backend/services/profile-defaults.js';
import { normalizeManualProfileValue } from '../../backend/services/state-memory.js';

import { applyListPatch, isListPatch } from './workspace/common.js';

function fail(message) {
  throw new Error(message);
}

export function profileView(worldId, entityType, profileDefaultsJson) {
  const defaults = parseProfileDefaults(profileDefaultsJson);
  const profile = {};
  for (const field of getEditableProfileFields(worldId, entityType)) {
    if (defaults[field.key] != null) profile[field.label] = defaults[field.key];
  }
  return profile;
}

function describeProfileFields(worldId, entityType) {
  return getEditableProfileFields(worldId, entityType)
    .map((field) => `${field.label}（${field.key}，${field.kind === 'list' ? '列表' : '文本'}）`)
    .join('、') || '（无）';
}

function findProfileField(fields, name) {
  return fields.find((field) => field.key === name) ?? fields.find((field) => field.label === name);
}

// 玩家的人格由用户扮演，没有对应档案；模型常照角色卡一起写上。
const isRoleOnly = (entityType, name) => entityType === 'player'
  && getProfileFieldDefinitions('character').some((f) => f.group === '人格' && (f.key === name || f.label === name));

/** 玩家卡里写了但不会保存的人格档案，供回执说明 */
export function ignoredProfileNote(entityType, values) {
  const names = Object.keys(values ?? {}).filter((name) => isRoleOnly(entityType, name));
  return names.length > 0 ? `；玩家卡没有人格档案，未保存 ${names.join('、')}，这些写在 system_prompt 里` : '';
}

// currentJson 是卡片现有的档案（新建时不传）：列表字段写成 { add, remove } 时在它的基础上增删。
function resolveProfileWrites(worldId, entityType, values, currentJson) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) fail('profile 必须是 { 字段标签或 key: 值 } 对象');
  const fields = getEditableProfileFields(worldId, entityType);
  const available = describeProfileFields(worldId, entityType);
  const current = parseProfileDefaults(currentJson);
  const writes = [];
  const someSaved = Object.keys(values).some((name) => findProfileField(fields, name));
  for (const [name, given] of Object.entries(values)) {
    const field = findProfileField(fields, name);
    if (!field && someSaved && isRoleOnly(entityType, name)) continue;
    if (!field) fail(`没有档案字段 "${name}"。可用字段：${available}`);
    const raw = field.kind === 'list' && isListPatch(given) ? applyListPatch(current[field.key], given, field.label) : given;
    if (raw != null) {
      try {
        normalizeManualProfileValue(field, raw);
      } catch (err) {
        fail(`档案字段 ${field.label}：${err.message}`);
      }
    }
    writes.push([field.key, raw == null ? null : JSON.stringify(raw)]);
  }
  return writes;
}

/** 校验档案字段。创建前调用，避免卡片已落库后才发现字段写错。 */
export function assertProfileValues(worldId, entityType, values, currentJson) {
  if (values) resolveProfileWrites(worldId, entityType, values, currentJson);
}

/** 先校验全部字段，再逐字段写入。null、空文本、空列表表示清除。 */
export function applyProfileValues(kind, id, worldId, entityType, values, currentJson) {
  if (!values) return;
  for (const [fieldKey, valueJson] of resolveProfileWrites(worldId, entityType, values, currentJson)) {
    updateProfileDefault(kind, id, fieldKey, valueJson);
  }
}
