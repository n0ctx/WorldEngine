import crypto from 'node:crypto';
import db from '../index.js';

/**
 * 创建消息
 * @param {object} data - { session_id, role, content, attachments?, dice_rolls?, created_at? }
 */
export function createMessage(data) {
  const id = crypto.randomUUID();
  const now = data.created_at ?? Date.now();
  const attachments = data.attachments ? JSON.stringify(data.attachments) : null;

  db.prepare(`
    INSERT INTO messages (id, session_id, role, content, attachments, dice_rolls, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, data.session_id, data.role, data.content, attachments, encodeDiceRolls(data.dice_rolls), now);

  return getMessageById(id);
}

/**
 * 根据 id 获取单条消息，attachments 自动 JSON.parse
 */
export function getMessageById(id) {
  const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  if (row) hydrateMessageRow(row);
  return row;
}

/** 把消息行里以 JSON 字符串存储的列就地解析为对象 / 数组 */
function hydrateMessageRow(row) {
  row.attachments = row.attachments ? JSON.parse(row.attachments) : null;
  row.token_usage = row.token_usage ? JSON.parse(row.token_usage) : null;
  row.next_options = parseTrimmedStrings(row.next_options);
  row.activated_entries = parseActivatedEntries(row.activated_entries);
  row.danmaku = parseTrimmedStrings(row.danmaku);
  row.dice_rolls = parseDiceRolls(row.dice_rolls);
}

function encodeDiceRolls(record) {
  return record ? JSON.stringify(record) : null;
}

/** 掷骰记录 { status, results }；损坏时按没掷过处理 */
function parseDiceRolls(raw) {
  if (!raw) return null;
  try {
    const record = JSON.parse(raw);
    return Array.isArray(record?.results) ? record : null;
  } catch {
    return null;
  }
}

/** 更新单条消息的掷骰记录；传 null 清空 */
export function updateMessageDiceRolls(id, record) {
  db.prepare('UPDATE messages SET dice_rolls = ? WHERE id = ?').run(encodeDiceRolls(record), id);
}

/** next_options / danmaku：JSON 字符串数组，去掉空白项；为空或非法时返回 null */
function parseTrimmedStrings(raw) {
  if (!raw) return null;
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return null;
    const cleaned = arr.filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim());
    return cleaned.length > 0 ? cleaned : null;
  } catch {
    return null;
  }
}

function parseActivatedEntries(raw) {
  if (!raw) return null;
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr) || arr.length === 0) return null;
    return arr;
  } catch {
    return null;
  }
}

/**
 * 获取某会话下的消息，按 created_at 升序，支持分页，attachments 自动 JSON.parse
 */
export function getMessagesBySessionId(sessionId, limit = 50, offset = 0) {
  // limit 传 null/undefined/<=0 时不分页，返回全部消息（用于一次性加载会话视图）
  const unlimited = limit == null || !(Number(limit) > 0);
  const rows = unlimited
    ? db.prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC').all(sessionId)
    : db.prepare(
        'SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC LIMIT ? OFFSET ?',
      ).all(sessionId, limit, offset);

  for (const row of rows) hydrateMessageRow(row);
  return rows;
}

/**
 * 取某会话最新一条 assistant 消息的 id（按 created_at/rowid 倒序）；无则返回 null。
 */
export function getLatestAssistantMessageId(sessionId) {
  const row = db.prepare(
    `SELECT id FROM messages WHERE session_id = ? AND role = 'assistant'
     ORDER BY created_at DESC, rowid DESC LIMIT 1`,
  ).get(sessionId);
  return row?.id ?? null;
}

/**
 * 更新单条消息的 danmaku 字段（JSON 字符串数组）；空数组等价清空。
 */
export function updateMessageDanmaku(id, comments) {
  const arr = Array.isArray(comments) ? comments.filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim()) : [];
  const value = arr.length > 0 ? JSON.stringify(arr) : null;
  db.prepare('UPDATE messages SET danmaku = ? WHERE id = ?').run(value, id);
}

/**
 * 取该会话最后一条 user + 最后一条 assistant 消息（只含 role/content）。
 * 两次 LIMIT 1 索引查询，避免为「本轮文本」全量加载历史。
 * @returns {Array<{role, content}>} 命中的消息（0~2 条，顺序不保证）
 */
export function getLastTurnMessages(sessionId) {
  const last = (role) =>
    db.prepare(
      'SELECT role, content FROM messages WHERE session_id = ? AND role = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
    ).get(sessionId, role);
  return [last('user'), last('assistant')].filter(Boolean);
}

/**
 * 更新单条消息的 activated_entries 字段（JSON 数组：[{id,title,trigger_type}]）
 */
export function updateMessageActivatedEntries(id, entries) {
  const arr = Array.isArray(entries) ? entries.filter((e) => e && typeof e.title === 'string') : [];
  const value = arr.length > 0 ? JSON.stringify(arr) : null;
  db.prepare('UPDATE messages SET activated_entries = ? WHERE id = ?').run(value, id);
}

/**
 * 更新单条消息的 next_options 字段（JSON 数组）；传入空数组等价清空。
 */
export function updateMessageNextOptions(id, options) {
  const arr = Array.isArray(options) ? options.filter((v) => typeof v === 'string' && v.trim()) : [];
  const value = arr.length > 0 ? JSON.stringify(arr) : null;
  db.prepare('UPDATE messages SET next_options = ? WHERE id = ?').run(value, id);
}

/**
 * 更新单条消息的 attachments 字段
 */
export function updateMessageAttachments(id, paths) {
  db.prepare('UPDATE messages SET attachments = ? WHERE id = ?')
    .run(JSON.stringify(paths), id);
}

/**
 * 更新单条消息的 content
 */
export function updateMessageContent(id, content) {
  db.prepare('UPDATE messages SET content = ? WHERE id = ?').run(content, id);
  return getMessageById(id);
}

/**
 * 更新单条消息的 token_usage 字段
 * @param {string} id - 消息 id
 * @param {object} usage - { prompt_tokens, completion_tokens, cache_creation_tokens?, cache_read_tokens? }
 */
export function updateMessageTokenUsage(id, usage) {
  db.prepare('UPDATE messages SET token_usage = ? WHERE id = ?')
    .run(JSON.stringify(usage), id);
}

export function getRegenerationTail(sessionId, anchorId) {
  return db.prepare(`
    SELECT id FROM messages WHERE session_id = ? AND EXISTS (
      SELECT 1 FROM messages WHERE id = ? AND session_id = ? AND role = 'user'
    ) ORDER BY created_at DESC, rowid DESC LIMIT 1
  `).get(sessionId, anchorId, sessionId)?.id;
}

export function getRegenerationOriginals(sessionId, mode) {
  const row = db.prepare(`
    SELECT r.originals_json FROM regeneration_originals r JOIN sessions s ON s.id = r.session_id
    WHERE r.session_id = ? AND s.mode = ?
  `).get(sessionId, mode);
  return row ? JSON.parse(row.originals_json) : null;
}

/**
 * 删除指定消息之后的所有消息（不含该消息本身），基于 created_at 排序
 */
export function deleteMessagesAfter(messageId) {
  const msg = db.prepare('SELECT session_id, created_at, rowid FROM messages WHERE id = ?').get(messageId);
  if (!msg) return { changes: 0 };

  return db.prepare(
    `DELETE FROM messages
     WHERE session_id = ?
       AND (created_at > ? OR (created_at = ? AND rowid > ?))`,
  ).run(msg.session_id, msg.created_at, msg.created_at, msg.rowid);
}

/**
 * 硬删除单条消息
 */
export function deleteMessage(id) {
  return db.prepare('DELETE FROM messages WHERE id = ?').run(id);
}

export function listDeletedSessionMessages(sessionIds) {
  return db.prepare('SELECT id FROM messages WHERE session_id IN (SELECT value FROM json_each(?)) ORDER BY rowid')
    .pluck().all(JSON.stringify([...sessionIds]));
}

export function anyMessagesRemain(ids) {
  return Boolean(db.prepare('SELECT 1 FROM messages WHERE id IN (SELECT value FROM json_each(?)) LIMIT 1')
    .get(JSON.stringify([...ids])));
}

/**
 * 删除某会话下的所有消息
 */
export function deleteAllMessagesBySessionId(sessionId) {
  return db.prepare('DELETE FROM messages WHERE session_id = ?').run(sessionId);
}

// ─── 副作用清理辅助查询（只读） ──────────────────────────────────

/**
 * 解析单行 attachments JSON，返回 string[] 或 []
 */
function parseAttachments(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v) => typeof v === 'string');
  } catch {
    return [];
  }
}

/**
 * 获取单条消息的附件路径列表
 * @param {string} messageId
 * @returns {string[]}
 */
export function getAttachmentsByMessageId(messageId) {
  const row = db.prepare('SELECT attachments FROM messages WHERE id = ? AND attachments IS NOT NULL').get(messageId);
  return parseAttachments(row?.attachments);
}

/**
 * 批量获取多条消息的附件路径列表
 * @param {string[]} messageIds
 * @returns {string[]}
 */
export function getAttachmentsByMessageIds(messageIds) {
  if (!messageIds || messageIds.length === 0) return [];
  const result = [];
  for (const id of messageIds) {
    result.push(...getAttachmentsByMessageId(id));
  }
  return result;
}

/**
 * 获取某会话下所有消息的附件路径列表
 * @param {string} sessionId
 * @returns {string[]}
 */
export function getAttachmentsBySessionId(sessionId) {
  const rows = db.prepare(
    'SELECT attachments FROM messages WHERE session_id = ? AND attachments IS NOT NULL',
  ).all(sessionId);
  return rows.flatMap((r) => parseAttachments(r.attachments));
}

/**
 * 获取某角色下所有消息的附件路径列表（JOIN sessions）
 * @param {string} characterId
 * @returns {string[]}
 */
export function getAttachmentsByCharacterId(characterId) {
  const rows = db.prepare(`
    SELECT m.attachments
    FROM messages m
    JOIN sessions s ON m.session_id = s.id
    WHERE s.character_id = ? AND m.attachments IS NOT NULL
  `).all(characterId);
  return rows.flatMap((r) => parseAttachments(r.attachments));
}

/** 删除世界前核对附件归属和其它会话的引用，不加载消息正文。 */
export function* listAttachmentReferences() {
  const rows = db.prepare('SELECT id, session_id, attachments FROM messages WHERE attachments IS NOT NULL').iterate();
  for (const row of rows) {
    for (const file of parseAttachments(row.attachments)) {
      yield { id: row.id, sessionId: row.session_id, file };
    }
  }
}

/**
 * 获取某世界下所有消息的附件路径列表（JOIN sessions + characters）
 * @param {string} worldId
 * @returns {string[]}
 */
export function getAttachmentsByWorldId(worldId) {
  const rows = db.prepare(`
    SELECT m.attachments
    FROM messages m
    JOIN sessions s ON m.session_id = s.id
    JOIN characters c ON s.character_id = c.id
    WHERE c.world_id = ? AND m.attachments IS NOT NULL
  `).all(worldId);
  return rows.flatMap((r) => parseAttachments(r.attachments));
}

/**
 * 获取某会话下所有消息 id
 * @param {string} sessionId
 * @returns {string[]}
 */
export function getMessageIdsBySessionId(sessionId) {
  return db.prepare('SELECT id FROM messages WHERE session_id = ?')
    .all(sessionId)
    .map((r) => r.id);
}

/**
 * 获取指定消息之后（不含该消息本身）的所有消息 id，与 deleteMessagesAfter 条件一致
 * @param {string} messageId
 * @returns {string[]}
 */
export function getMessageIdsAfter(messageId) {
  const msg = db.prepare('SELECT session_id, created_at, rowid FROM messages WHERE id = ?').get(messageId);
  if (!msg) return [];
  return db.prepare(
    `SELECT id FROM messages
     WHERE session_id = ?
       AND (created_at > ? OR (created_at = ? AND rowid > ?))
     ORDER BY created_at ASC, rowid ASC`,
  ).all(msg.session_id, msg.created_at, msg.created_at, msg.rowid).map((r) => r.id);
}
