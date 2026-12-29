import { MAX_CARD_PAYLOAD_BYTES, MAX_JSON_BODY_BYTES } from '../../../../shared/runtime-constants.mjs';
import { HttpError, request } from './request.js';
import { SETTINGS_MODE } from '../constants/settings';

const BASE = '/api';

/** 把 JSON 数据作为文件下载到本地 */
function downloadJson(data, filename) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * 导出角色卡，返回 JSON 数据对象
 */
export function exportCharacter(characterId) {
  return request(`${BASE}/characters/${characterId}/export`);
}

/**
 * 下载角色卡为 .wechar.json 文件
 */
export async function downloadCharacterCard(characterId, filename) {
  const data = await exportCharacter(characterId);
  downloadJson(data, filename || 'character.wechar.json');
}

/**
 * 导入角色卡到指定世界，返回新建角色
 */
export function importCharacter(worldId, data) {
  return submitImport(`${BASE}/worlds/${worldId}/import-character`, JSON.stringify(data), hasCreatedId);
}

/**
 * 导出世界卡，返回 JSON 数据对象
 */
export function exportWorld(worldId) {
  return request(`${BASE}/worlds/${worldId}/export`);
}

/**
 * 下载世界卡为 .weworld.json 文件
 */
export async function downloadWorldCard(worldId, filename) {
  const data = await exportWorld(worldId);
  downloadJson(data, filename || 'world.weworld.json');
}

/**
 * 导出玩家卡，返回 JSON 数据对象
 */
export function exportPersona(personaId) {
  return request(`${BASE}/personas/${personaId}/export`);
}

/**
 * 下载玩家卡为 .wepersona.json 文件
 */
export async function downloadPersonaCard(personaId, filename) {
  const data = await exportPersona(personaId);
  downloadJson(data, filename || 'persona.wepersona.json');
}

/**
 * 导入玩家卡到指定世界，返回新建玩家
 */
export function importPersona(worldId, data) {
  return submitImport(`${BASE}/worlds/${worldId}/import-persona`, JSON.stringify(data), hasCreatedId);
}

/**
 * 导入世界卡，返回新建世界
 */
export function importWorld(data) {
  return submitImport(`${BASE}/worlds/import`, JSON.stringify(data), hasCreatedId);
}

/**
 * 导出全局设置，返回 JSON 数据对象
 * @param {'chat'|'writing'} mode
 */
export function exportGlobalSettings(mode = SETTINGS_MODE.CHAT) {
  return request(`${BASE}/global-settings/export?mode=${mode}`);
}

/**
 * 下载全局设置为 .weglobal.json 文件
 * @param {'chat'|'writing'} mode
 */
export async function downloadGlobalSettings(mode = SETTINGS_MODE.CHAT) {
  const data = await exportGlobalSettings(mode);
  downloadJson(data, `worldengine-global-settings-${mode}.weglobal.json`);
}

function hasCreatedId(result) {
  return typeof result?.id === 'string' && result.id.trim().length > 0;
}

export class ImportOutcomeUnknown extends Error {}

export function importErrorMessage(error, scope) {
  return error instanceof ImportOutcomeUnknown
    ? `无法确认导入结果。请重新连接并刷新页面，检查${scope}。确认未导入后再试。`
    : `导入失败：${error.message}`;
}

// 代理可能在后端写入后才断开，超时、网关错误和没有错误说明的 5xx 都不能确认写入失败。
function isImportRejection(error) {
  if (!(error instanceof HttpError)) return false;
  if ([408, 502, 503, 504].includes(error.status)) return false;
  return error.status < 500 || error.hasReason;
}

async function submitImport(url, body, confirmed) {
  let result;
  try {
    result = await request(url, { method: 'POST', body });
  } catch (error) {
    if (isImportRejection(error)) throw error;
    throw new ImportOutcomeUnknown('无法确认导入结果', { cause: error });
  }
  if (!confirmed(result)) throw new ImportOutcomeUnknown('无法确认导入结果');
  return result;
}

export function importGlobalSettings(data) {
  return submitImport(`${BASE}/global-settings/import`, JSON.stringify(data),
    (result) => result?.ok === true && result.mode === (data.mode ?? SETTINGS_MODE.CHAT));
}

function migrationWarning(reason) {
  return `当前版本无法导入此迁移包：${reason}。如需完整备份，请退出应用后复制整个应用数据目录。`;
}

// 导入时重新序列化，不按带缩进的下载文件大小判断。
function migrationSizeWarning(body, worlds) {
  const encoder = new TextEncoder();
  // 明显超限的文件无需再分配一份 UTF-8 缓冲区。
  const bytes = body.length > MAX_JSON_BODY_BYTES ? Infinity : encoder.encode(body).byteLength;
  if (bytes > MAX_JSON_BODY_BYTES) return migrationWarning('迁移包过大');
  if (bytes <= MAX_CARD_PAYLOAD_BYTES || !Array.isArray(worlds)) return;
  for (const card of worlds) {
    if (encoder.encode(JSON.stringify(card)).byteLength > MAX_CARD_PAYLOAD_BYTES) {
      return migrationWarning('世界卡过大');
    }
  }
}

/**
 * 下载全量迁移包为 .wemigration.json 文件
 */
export async function downloadMigration() {
  const { import_warning, ...data } = await request(`${BASE}/migration/export?checkImport=1`);
  downloadJson(data, `worldengine-migration-${new Date().toISOString().slice(0, 10)}.wemigration.json`);
  return import_warning ? migrationWarning(import_warning) : migrationSizeWarning(JSON.stringify(data));
}

/**
 * 全量迁移导入
 */
export async function importMigration(data) {
  const body = JSON.stringify(data);
  const warning = migrationSizeWarning(body, data?.worlds);
  if (warning) throw new Error(warning);
  return submitImport(`${BASE}/migration/import`, body, (result) => {
    if (!Array.isArray(result?.worlds) || result.worlds.length !== (data.worlds?.length ?? 0)) return false;
    const settings = result.global_settings;
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return false;
    return [SETTINGS_MODE.CHAT, SETTINGS_MODE.WRITING].every((mode) =>
      data.global_settings?.[mode] ? settings[mode]?.ok === true : !settings[mode]);
  });
}

/**
 * 从文件中读取 JSON 并返回解析后的对象
 */
export function readJsonFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        resolve(JSON.parse(e.target.result));
      } catch {
        reject(new Error('文件格式错误，无法解析 JSON'));
      }
    };
    reader.onerror = () => reject(new Error('文件读取失败'));
    reader.readAsText(file);
  });
}
