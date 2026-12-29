import db from '../index.js';

// 导入与恢复共享 SQLite 写锁。SAVEPOINT 释放不代表提交，不能据此清理恢复记录。
export function withImportLock(callback) {
  if (db.inTransaction) throw new Error('导入必须使用独立事务');
  return db.transaction(() => callback(db.name)).immediate();
}

// 只保留最近一次有文件变更的提交标记，不将配置或密钥写进数据库。
export function markImport(id) {
  db.exec('CREATE TABLE IF NOT EXISTS import_commit (slot INTEGER PRIMARY KEY, id TEXT NOT NULL)');
  db.prepare('INSERT OR REPLACE INTO import_commit (slot, id) VALUES (1, ?)').run(id);
}

export function importCommitted(id) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'import_commit'").get()) return false;
  return db.prepare('SELECT id FROM import_commit WHERE slot = 1').get()?.id === id;
}
