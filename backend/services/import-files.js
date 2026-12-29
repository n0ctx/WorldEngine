import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { importCommitted, markImport } from '../db/queries/import-transaction.js';
import { UPLOADS_DIR } from '../utils/data-dir.js';
import { CONFIG_PATH } from './config.js';

const avatars = path.join(UPLOADS_DIR, 'avatars');
const exclusive = { flag: 'wx', mode: 0o600 };
// exFAT 等文件系统不支持硬链接；EEXIST 必须继续抛出，不能回退成覆盖。
const linkUnsupported = error => ['ENOTSUP', 'EPERM', 'ENOSYS'].includes(error.code);
const digest = data => createHash('sha256').update(data).digest('hex');
const locations = digest(JSON.stringify([path.resolve(CONFIG_PATH), avatars]));
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false, bigint: true });
const remove = file => fs.rmSync(file, { force: true });

function fileDigest(file) {
  const info = stat(file);
  if (!info) return null;
  return info.isFile() ? digest(fs.readFileSync(file)) : 'not-file';
}

// 只从运行时目录和受限的单段文件名还原路径，不接受导入数据指定的清理路径。
function imagePaths(id, name) {
  if (typeof name !== 'string' || !/^[\w-]{1,64}\.[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,63}$/.test(name)) {
    throw new Error('导入图片扩展名无效');
  }
  return { target: path.join(avatars, name), tmp: path.join(avatars, `.${id}.${name}.tmp`) };
}

function configPaths(id) {
  return { backup: `${CONFIG_PATH}.${id}.old`, tmp: `${CONFIG_PATH}.${id}.tmp` };
}

function writeJournal(journal, manifest) {
  fs.writeFileSync(`${journal}.tmp`, JSON.stringify(manifest), exclusive);
  fs.renameSync(`${journal}.tmp`, journal);
}

// exFAT 等无硬链接卷：独占创建目标（撞名仍抛 EEXIST），先记录目标身份再写内容，
// 恢复时凭身份区分本次写入与被外部替换的文件。
function publishWithoutHardLink(journal, manifest, entry, target, bytes) {
  const fd = fs.openSync(target, 'wx', 0o600);
  try {
    const info = fs.fstatSync(fd, { bigint: true });
    entry.dev = String(info.dev);
    entry.ino = String(info.ino);
    writeJournal(journal, manifest);
    fs.writeFileSync(fd, bytes);
  } finally {
    fs.closeSync(fd);
  }
}

function publishConfig(id, config, expected) {
  const { backup, tmp } = configPaths(id);
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  if (config.previous !== null) fs.writeFileSync(backup, config.previous, exclusive);
  fs.writeFileSync(tmp, config.contents, exclusive);
  if (fileDigest(CONFIG_PATH) !== expected) throw new Error('配置已被其他程序修改，未覆盖');
  fs.renameSync(tmp, CONFIG_PATH);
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
  for (const { name, bytes } of images) {
    const { target, tmp } = imagePaths(id, name);
    const entry = manifest.images.find(image => image.name === name);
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
  if (entry.dev != null) {
    // 无硬链接回退：目标是本次导入独占创建的，身份一致即未被外部替换，含半成品写入也可撤销。
    if (String(current.dev) === entry.dev && String(current.ino) === entry.ino) remove(target);
    return;
  }
  const staged = stat(tmp);
  if (!staged || staged.dev !== current.dev || staged.ino !== current.ino) return;
  if (fileDigest(target) === hash) remove(target);
}

function recoverConfig(id, config, committed) {
  const { backup, tmp } = configPaths(id);
  if (!committed && !stat(tmp) && fileDigest(CONFIG_PATH) === config.after) {
    if (config.before === null) fs.unlinkSync(CONFIG_PATH);
    else {
      if (fileDigest(backup) !== config.before) throw new Error('导入前的配置备份已损坏，未覆盖当前配置');
      fs.renameSync(backup, CONFIG_PATH);
    }
  }
  remove(tmp);
  remove(backup);
}

// 每步可重入：先处理目标，再删对应暂存，最后删清单。恢复中断后不依赖内存进度。
export function reconcileImportFiles(dbPath) {
  const journal = `${dbPath}.import-pending`;
  remove(`${journal}.tmp`);
  if (!stat(journal)) return;
  const manifest = JSON.parse(fs.readFileSync(journal, 'utf8'));
  const { id, images, config } = manifest;
  if (manifest.locations !== locations || typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) {
    throw new Error('导入恢复记录与当前数据路径不符，请检查数据库和配置目录');
  }
  const committed = importCommitted(id);
  const failures = [];
  if (config) {
    try {
      recoverConfig(id, config, committed);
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
}
