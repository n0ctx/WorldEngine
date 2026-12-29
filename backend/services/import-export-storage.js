import fs from 'node:fs';
import path from 'node:path';
import { UPLOADS_DIR } from '../utils/data-dir.js';

import { runImportTransaction } from '../db/queries/import-export.js';
import { buildGlobalConfigPatch } from './import-config-patch.js';
import { applyImportConfig } from './config.js';

const AVATARS_DIR = path.join(UPLOADS_DIR, 'avatars');

function saveAvatarFile(undo, entityId, avatarBase64, avatarMime) {
  if (!avatarBase64 || !avatarMime) return null;
  const ext = avatarMime.split('/')[1]?.replace('jpeg', 'jpg') || 'jpg';
  const filename = `${entityId}.${ext}`;
  const target = path.join(AVATARS_DIR, filename);
  const fd = fs.openSync(target, 'wx');
  // 独占创建成功后立即登记，写到一半失败也能清理；已有文件不归本次导入所有。
  undo.push(() => fs.rmSync(target, { force: true }));
  try {
    fs.writeFileSync(fd, Buffer.from(avatarBase64, 'base64'));
  } finally {
    fs.closeSync(fd);
  }
  return `avatars/${filename}`;
}

export function readExportImage(relativePath) {
  if (!relativePath) return {};
  const imageFile = path.join(UPLOADS_DIR, relativePath);
  if (!fs.existsSync(imageFile)) return {};

  const ext = path.extname(imageFile).toLowerCase().replace('.', '');
  return {
    avatarBase64: fs.readFileSync(imageFile).toString('base64'),
    avatarMime: ext === 'jpg' ? 'image/jpeg' : `image/${ext}`,
  };
}

// 补偿同步异常（含 COMMIT 失败），不保证进程崩溃时文件系统与 SQLite 跨介质原子提交。
export function runImport(importRows) {
  const undo = [];
  const patches = [];
  function queueSettings(data, mode) {
    const patch = buildGlobalConfigPatch(data, mode);
    if (patch) patches.push(patch);
  }
  try {
    return runImportTransaction(() => {
      const result = importRows({ queueSettings, saveAvatar: saveAvatarFile.bind(null, undo) });
      if (patches.length) undo.push(applyImportConfig(patches));
      return result;
    });
  } catch (error) {
    const failures = [];
    for (const revert of undo.reverse()) {
      try {
        revert();
      } catch (failure) {
        failures.push(failure);
      }
    }
    if (failures.length) {
      const incomplete = new AggregateError([error, ...failures], `导入失败，部分文件未恢复：${error.message}`, { cause: error });
      incomplete.code = 'IMPORT_ROLLBACK_INCOMPLETE';
      throw incomplete;
    }
    throw error;
  }
}
