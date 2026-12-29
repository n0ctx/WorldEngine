import crypto from 'node:crypto';
import db from '../index.js';
import { updateRowFields, reorderRows } from './_update-helpers.js';

/**
 * 创建世界，返回新记录
 */
export function createWorld(data) {
  const id = crypto.randomUUID();
  const now = Date.now();
  const maxRow = db.prepare('SELECT MAX(sort_order) AS max_sort FROM worlds').get();
  const sortOrder = (maxRow?.max_sort ?? -1) + 1;
  const stmt = db.prepare(`
    INSERT INTO worlds (id, name, description, temperature, max_tokens, sampling_json, profile_defaults_json, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    id,
    data.name,
    data.description ?? '',
    data.temperature ?? null,
    data.max_tokens ?? null,
    data.sampling_json ?? '{}',
    data.profile_defaults_json ?? '{}',
    sortOrder,
    now,
    now,
  );
  return getWorldById(id);
}

/**
 * 根据 id 获取单个世界，不存在返回 undefined
 */
export function getWorldById(id) {
  return db.prepare('SELECT * FROM worlds WHERE id = ?').get(id);
}

/**
 * 获取所有世界，按 created_at 升序
 */
export function getAllWorlds() {
  return db.prepare('SELECT * FROM worlds ORDER BY sort_order ASC, created_at ASC').all();
}

/**
 * 批量更新世界排序（传入 [{id, sort_order}, ...] 数组）
 */
export function reorderWorlds(items) {
  reorderRows('worlds', items);
}

/**
 * 部分更新世界字段，返回更新后的记录
 */
export function updateWorld(id, patch) {
  return updateRowFields('worlds', id, patch, ['name', 'description', 'temperature', 'max_tokens', 'sampling_json', 'cover_path', 'accent_color', 'accent_source', 'onboarding_dismissed']);
}

/** 写入世界卡的档案默认值（已校验的 { time?, location? } JSON）。 */
export function setWorldProfileDefaults(id, profileDefaultsJson) {
  db.prepare('UPDATE worlds SET profile_defaults_json = ?, updated_at = ? WHERE id = ?').run(profileDefaultsJson, Date.now(), id);
}

/** 删除世界前核对图片归属和跨世界复用；仅取文件引用。 */
export function listWorldImageReferences() {
  return db.prepare(`
    SELECT id AS world_id, id, cover_path AS file, 'world_' AS prefix FROM worlds WHERE cover_path IS NOT NULL
    UNION ALL
    SELECT world_id, id, avatar_path, 'persona-' FROM personas WHERE avatar_path IS NOT NULL
    UNION ALL
    SELECT world_id, id, avatar_path, '' FROM characters WHERE avatar_path IS NOT NULL
  `).iterate();
}

/**
 * 硬删除世界（SQLite 外键级联自动处理子数据）
 */
export function deleteWorld(id) {
  return db.prepare('DELETE FROM worlds WHERE id = ?').run(id);
}
