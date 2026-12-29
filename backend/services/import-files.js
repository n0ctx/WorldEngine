import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { importCommitted, markImport } from '../db/queries/import-transaction.js';
import { UPLOADS_DIR } from '../utils/data-dir.js';
import { CONFIG_PATH } from './config.js';

const avatars = path.join(UPLOADS_DIR, 'avatars');
const exclusive = { flag: 'wx', mode: 0o600 };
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
  fs.writeFileSync(`${journal}.tmp`, JSON.stringify(manifest), exclusive);
  fs.renameSync(`${journal}.tmp`, journal);
  for (const { name, bytes } of images) {
    const { target, tmp } = imagePaths(id, name);
    fs.writeFileSync(tmp, bytes, exclusive);
    // 独占发布，同时保留文件身份，便于区分重名文件和中途被替换的文件。
    fs.linkSync(tmp, target);
  }
  if (config) publishConfig(id, config, manifest.config.before);
}

function undoImage(target, tmp, hash) {
  const staged = stat(tmp);
  const current = stat(target);
  if (!staged || !current || staged.dev !== current.dev || staged.ino !== current.ino) return;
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
  for (const { name, hash } of images) {
    try {
      const { target, tmp } = imagePaths(id, name);
      if (!committed) undoImage(target, tmp, hash);
      if (stat(tmp)) fs.unlinkSync(tmp);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, '导入文件恢复未完成，请检查配置和图片');
  fs.unlinkSync(journal);
}
