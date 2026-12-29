import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { importCommitted, markImport } from '../db/queries/import-transaction.js';
import { UPLOADS_DIR } from '../utils/data-dir.js';
import { CONFIG_PATH } from './config.js';

import { exclusive, digest, stat, remove, fileDigest } from './import-file-ops.js';
import { publishConfig, recoverConfig } from './import-config-files.js';

const avatars = path.join(UPLOADS_DIR, 'avatars');

const locations = digest(JSON.stringify([path.resolve(CONFIG_PATH), avatars]));
// 不支持硬链接时回退为独占写入，不能覆盖同名文件。
const linkUnsupported = error => ['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'ENOSYS'].includes(error.code);

// 只从运行时目录和受限的单段文件名还原路径，不接受导入数据指定的清理路径。
function imagePaths(id, name) {
  if (typeof name !== 'string' || !/^[\w-]{1,64}\.[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,63}$/.test(name)) {
    throw new Error('导入图片扩展名无效');
  }
  return { target: path.join(avatars, name), tmp: path.join(avatars, `.${id}.${name}.tmp`) };
}

function writeJournal(journal, manifest) {
  fs.writeFileSync(`${journal}.tmp`, JSON.stringify(manifest), exclusive);
  fs.renameSync(`${journal}.tmp`, journal);
}

// exFAT 等无硬链接卷：独占创建目标（撞名仍抛 EEXIST），先记录目标身份再写内容，
// 恢复时凭身份区分本次写入与被外部替换的文件。
function publishWithoutHardLink(journal, manifest, entry, target, bytes) {
  if (stat(target)) throw Object.assign(new Error('EEXIST: 图片已存在'), { code: 'EEXIST' });
  entry.phase = 'creating';
  writeJournal(journal, manifest);
  const fd = fs.openSync(target, 'wx', 0o600);
  try {
    const info = fs.fstatSync(fd, { bigint: true });
    entry.dev = String(info.dev);
    entry.ino = String(info.ino);
    entry.phase = 'writing';
    writeJournal(journal, manifest);
    fs.writeFileSync(fd, bytes);
  } finally {
    fs.closeSync(fd);
  }
  entry.phase = 'published';
  writeJournal(journal, manifest);
}

// 先发布完整清单，再写任何业务文件。SQLite 提交后同一份清单只用于清理暂存文件。
export function publishImportFiles(dbPath, images, config) {
  if (config && config.previous === config.contents) config = null;
  if (!images.length && !config) return;
  const id = randomUUID();
  const journal = `${dbPath}.import-pending`;
  // 清单一旦发布必须可恢复，先拒绝非法或过长的文件名。
  for (const { name } of images) imagePaths(id, name);
  const manifest = {
    id, locations,
    images: images.map(({ name, bytes }) => ({ name, hash: digest(bytes) })),
    config: config && { before: config.previous === null ? null : digest(config.previous), after: digest(config.contents) },
  };
  markImport(id);
  writeJournal(journal, manifest);
  for (const [index, { name, bytes }] of images.entries()) {
    const { target, tmp } = imagePaths(id, name);
    const entry = manifest.images[index];
    fs.writeFileSync(tmp, bytes, exclusive);
    // 独占发布，同时保留文件身份，便于区分重名文件和中途被替换的文件。
    try {
      fs.linkSync(tmp, target);
    } catch (error) {
      if (!linkUnsupported(error)) throw error;
      publishWithoutHardLink(journal, manifest, entry, target, bytes);
    }
  }
  if (config) publishConfig(id, config, manifest.config.before);
}

function undoImage(target, tmp, hash, entry) {
  const current = stat(target);
  if (!current || !current.isFile()) return;
  // 独占创建和登记身份之间若进程中断，空文件的所有权无法证明，隔离而非删除。
  if (entry.phase === 'creating') {
    if (current.size === 0n) fs.renameSync(target, path.join(UPLOADS_DIR, `${randomUUID()}.empty.conflict`));
    return;
  }
  if (entry.dev != null) {
    // 原地编辑不会改变文件身份；只有完整内容或与暂存内容吻合的中断写入才归本次导入。
    if (String(current.dev) !== entry.dev || String(current.ino) !== entry.ino) return;
    const staged = stat(tmp);
    if (!staged?.isFile() || current.size > staged.size) return;
    if (entry.phase !== 'writing' && current.size !== staged.size) return;
    const original = fs.readFileSync(tmp);
    if (digest(original) === hash && original.subarray(0, Number(current.size)).equals(fs.readFileSync(target))) {
      remove(target);
    }
    return;
  }
  const staged = stat(tmp);
  if (!staged || staged.dev !== current.dev || staged.ino !== current.ino) return;
  if (fileDigest(target) === hash) remove(target);
}

function readJournal(journal) {
  remove(`${journal}.tmp`);
  if (!stat(journal)) return;
  const manifest = JSON.parse(fs.readFileSync(journal, 'utf8'));
  const { id } = manifest;
  if (manifest.locations !== locations || typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) {
    throw new Error('导入恢复记录与当前数据路径不符，请检查数据库和配置目录');
  }
  return manifest;
}

// 每步可重入：先处理目标，再删对应暂存，最后删清单。恢复中断后不依赖内存进度。
export function reconcileImportFiles(dbPath) {
  const journal = `${dbPath}.import-pending`;
  const manifest = readJournal(journal);
  if (!manifest) return false;
  const { id, images, config } = manifest;
  const committed = importCommitted(id);
  const failures = [];
  let conflict = false;
  if (config) {
    try {
      conflict = recoverConfig(id, config, committed);
    } catch (error) {
      failures.push(error);
    }
  }
  for (const { name, hash, ...entry } of images) {
    try {
      const { target, tmp } = imagePaths(id, name);
      if (!committed) undoImage(target, tmp, hash, entry);
      if (stat(tmp)) fs.unlinkSync(tmp);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, '导入文件恢复未完成，请检查配置和图片');
  fs.unlinkSync(journal);
  return conflict;
}
