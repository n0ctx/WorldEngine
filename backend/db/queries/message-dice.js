import db from '../index.js';

export function encodeDiceRolls(record) {
  return record ? JSON.stringify(record) : null;
}

/** 掷骰记录 { status, results }；损坏时按没掷过处理 */
export function parseDiceRolls(raw) {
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
