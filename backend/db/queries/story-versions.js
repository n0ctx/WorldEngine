import { randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import db from '../index.js';
import { captureFieldIds, sessionFieldWorld, snapshotFieldResolver } from './state-field-identity.js';
import { stripThinkBlocksFromText } from '../../utils/turn-dialogue.js';
import { extractPreviewText } from '../../utils/text-preview.js';

// 仅交换故事数据。任务、诊断日志和可按原文重建的召回索引不随版本复制。
// 插入消息会清除重生成记录，因此必须最后恢复原回复。
export const STORY_TABLES = [
  'messages', 'turn_records', 'context_blocks', 'context_state', 'chapter_titles', 'daily_entries',
  'session_world_state_values', 'session_persona_state_values', 'session_character_state_values',
  'session_entity_state_values', 'state_entities', 'state_profile_fields', 'state_dynamic',
  'state_relations', 'state_threads', 'state_world_profile', 'state_presence', 'state_update_rejections',
  'regeneration_originals',
];

function preview(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const text = extractPreviewText(stripThinkBlocksFromText(messages[i].content));
    if (text) return Array.from(text).slice(0, 80).join('');
  }
  return '';
}

export function saveVersion(sessionId, label, { pending = false } = {}) {
  return db.transaction(() => {
    const session = db.prepare(`SELECT id, title, story_label, state_baseline_json, diary_date_mode, keyword_active_state
      FROM sessions WHERE id = ?`).get(sessionId);
    if (!session) throw new Error('会话不存在');
    const id = randomUUID();
    const tables = {};
    // guard-allow(perf-shape): 固定的故事表清单，读取次数不随消息或记忆条数增长。
    for (const table of STORY_TABLES) {
      const order = table === 'messages' ? 'created_at, rowid' : 'rowid';
      tables[table] = db.prepare(`SELECT * FROM ${table} WHERE session_id = ? ORDER BY ${order}`).all(sessionId);
    }
    const fieldIds = captureFieldIds(sessionFieldWorld(sessionId));
    const snapshot = gzipSync(JSON.stringify({ format: 1, id, session, tables, fieldIds }), { level: 1 });
    db.prepare(`INSERT INTO story_versions (id, session_id, label, preview, message_count, created_at, pending, snapshot)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, sessionId, label, preview(tables.messages), tables.messages.length, Date.now(), Number(pending), snapshot);
    db.prepare(`INSERT INTO story_version_attachments (version_id, message_id, attachments)
      SELECT ?, id, attachments FROM messages WHERE session_id = ? AND attachments IS NOT NULL`).run(id, sessionId);
    return id;
  })();
}

export function listVersions(sessionId) {
  return db.prepare(`SELECT id, label, preview, message_count AS messageCount, created_at AS createdAt
    FROM story_versions WHERE session_id = ? AND pending = 0 ORDER BY created_at DESC, rowid DESC`).all(sessionId);
}

export function listPendingVersions() {
  return db.prepare(`SELECT session_id AS sessionId, id AS versionId FROM story_versions WHERE pending = 1 ORDER BY rowid`).all();
}

function notFound() {
  return Object.assign(new Error('故事版本不存在'), { code: 'STORY_VERSION_NOT_FOUND' });
}

export function publishVersion(sessionId, versionId) {
  const result = db.prepare('UPDATE story_versions SET pending = 0 WHERE session_id = ? AND id = ?').run(sessionId, versionId);
  if (!result.changes) throw notFound();
}

export function discardVersion(sessionId, versionId) {
  db.prepare('DELETE FROM story_versions WHERE session_id = ? AND id = ?').run(sessionId, versionId);
}

function invalid() {
  return Object.assign(new Error('故事版本数据损坏或格式不兼容'), { code: 'STORY_VERSION_INVALID' });
}

function decode(version) {
  let data;
  try {
    data = JSON.parse(gunzipSync(version.snapshot));
  } catch {
    throw invalid();
  }
  if (data?.format !== 1 || data.id !== version.id || data.session?.id !== version.session_id
    || data.tables?.messages?.length !== version.message_count) throw invalid();
  for (const table of STORY_TABLES) {
    const rows = data.tables[table];
    if (!Array.isArray(rows) || rows.some(row => row?.session_id !== version.session_id)) throw invalid();
  }
  for (const row of data.tables.regeneration_originals) {
    if (!data.tables.messages.some(message => message.id === row.anchor_id)) throw invalid();
  }
  return data;
}

function restoreRows(table, rows) {
  if (!rows.length) return;
  // 列名仅取自当前数据库，新增列沿用默认值；不要把快照里的键拼进 SQL。
  const columns = db.pragma(`table_info(${table})`).map(column => column.name)
    .filter(name => Object.hasOwn(rows[0], name));
  const names = columns.map(name => `"${name.replaceAll('"', '""')}"`).join(', ');
  const insert = db.prepare(`INSERT INTO ${table} (${names}) VALUES (${columns.map(() => '?').join(', ')})`);
  for (const row of rows) {
    insert.run(...columns.map(name => row[name]));
  }
}

// 角色卡属于世界，可能在版本搁置时被删除。按活动表的 SET NULL / CASCADE 规则同步。
function detachDeletedCharacters(tables) {
  const ids = tables.state_entities.map(row => row.card_id)
    .concat(tables.session_character_state_values.map(row => row.character_id)).filter(Boolean);
  if (!ids.length) return;
  const existing = new Set(db.prepare('SELECT id FROM characters WHERE id IN (SELECT value FROM json_each(?))')
    .pluck().all(JSON.stringify(ids)));
  for (const entity of tables.state_entities) {
    if (!existing.has(entity.card_id)) entity.card_id = null;
  }
  tables.session_character_state_values = tables.session_character_state_values
    .filter(row => existing.has(row.character_id));
}

export function purgeVersionDiaries(sessionIds = null) {
  db.transaction(() => {
    const read = db.prepare('SELECT * FROM story_versions WHERE id = ?');
    const update = db.prepare('UPDATE story_versions SET snapshot = ? WHERE id = ?');
    const targets = db.prepare('SELECT id FROM story_versions WHERE ? IS NULL OR session_id IN (SELECT value FROM json_each(?))')
      .pluck().all(sessionIds && JSON.stringify(sessionIds), JSON.stringify(sessionIds));
    // guard-allow(perf-shape): 全量清空日记时每次仅读一个压缩包，避免把所有历史版本同时载入内存。
    for (const id of targets) {
      const data = decode(read.get(id));
      if (!data.tables.daily_entries.length) continue;
      data.tables.daily_entries = [];
      update.run(gzipSync(JSON.stringify(data), { level: 1 }), id);
    }
  })();
}

function reconcileFieldKeys(sessionId, tables, fieldIds) {
  const resolve = snapshotFieldResolver(sessionFieldWorld(sessionId), fieldIds);
  for (const kind of ['world', 'persona', 'character', 'entity']) {
    const table = `session_${kind}_state_values`;
    tables[table] = tables[table].filter(row => {
      row.field_key = resolve(kind === 'entity' ? 'character' : kind, row.field_key);
      return row.field_key !== undefined;
    });
  }
}

export function restoreVersion(sessionId, versionId) {
  db.transaction(() => {
    const version = db.prepare('SELECT * FROM story_versions WHERE session_id = ? AND id = ?').get(sessionId, versionId);
    if (!version) throw notFound();
    const { session, tables, fieldIds } = decode(version);
    detachDeletedCharacters(tables);
    reconcileFieldKeys(sessionId, tables, fieldIds);
    // guard-allow(perf-shape): 固定的故事表清单，每张表一次删除当前会话的所有行。
    for (const table of STORY_TABLES) db.prepare(`DELETE FROM ${table} WHERE session_id = ?`).run(sessionId);
    for (const table of STORY_TABLES) restoreRows(table, tables[table]);
    db.prepare(`UPDATE sessions SET title = ?, story_label = ?, state_baseline_json = ?, diary_date_mode = ?,
      keyword_active_state = ?, updated_at = ? WHERE id = ?`).run(session.title, version.label,
      session.state_baseline_json, session.diary_date_mode, session.keyword_active_state, Date.now(), sessionId);
    discardVersion(sessionId, versionId);
  })();
}

export function versionAttachments(sessionId) {
  return db.prepare(`SELECT a.attachments FROM story_version_attachments a
    JOIN story_versions v ON v.id = a.version_id WHERE v.session_id = ?`).pluck().all(sessionId);
}

export function listVersionAttachmentReferences() {
  const result = [];
  const rows = db.prepare(`SELECT v.session_id AS sessionId, a.message_id AS id, a.attachments
    FROM story_version_attachments a JOIN story_versions v ON v.id = a.version_id`).iterate();
  for (const { sessionId, id, attachments } of rows) {
    let files;
    try {
      files = JSON.parse(attachments);
    } catch {
      continue;
    }
    if (!Array.isArray(files)) continue;
    for (const file of files) {
      if (typeof file === 'string') result.push({ sessionId, id, file });
    }
  }
  return result;
}
