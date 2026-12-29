import fs from 'node:fs';
import path from 'node:path';
import { UPLOADS_DIR } from '../utils/data-dir.js';
import { createLogger } from '../utils/logger.js';
import { withImportLock } from '../db/queries/import-transaction.js';
import { buildGlobalConfigPatch } from './import-config-patch.js';
import { prepareImportConfig } from './config.js';
import { publishImportFiles, reconcileImportFiles } from './import-files.js';

const log = createLogger('svc', 'green');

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

export function recoverImport(afterRecovery) {
  return withImportLock(dbPath => {
    if (reconcileImportFiles(dbPath)) {
      const reason = '配置已被外部修改，导入前的副本保存在配置目录的 .old.conflict 文件中';
      log.warn(reason);
      if (!afterRecovery) throw new Error(reason);
    }
    return afterRecovery?.(dbPath);
  });
}

export function runImport(importRows) {
  const images = [];
  const patches = [];
  function saveAvatar(entityId, avatarBase64, avatarMime) {
    if (!avatarBase64 || !avatarMime) return null;
    const ext = avatarMime.split('/')[1]?.replace('jpeg', 'jpg') || 'jpg';
    const name = `${entityId}.${ext}`;
    images.push({ name, bytes: Buffer.from(avatarBase64, 'base64') });
    return `avatars/${name}`;
  }
  function queueSettings(data, mode) {
    const patch = buildGlobalConfigPatch(data, mode);
    if (patch) patches.push(patch);
  }
  let result;
  try {
    result = recoverImport(dbPath => {
      const imported = importRows({ queueSettings, saveAvatar });
      publishImportFiles(dbPath, images, patches.length ? prepareImportConfig(patches) : null);
      return imported;
    });
  } catch (error) {
    try {
      recoverImport();
    } catch (failure) {
      const incomplete = new AggregateError([error, failure], `导入失败，部分文件未恢复：${error.message}`, { cause: error });
      incomplete.code = 'IMPORT_ROLLBACK_INCOMPLETE';
      throw incomplete;
    }
    throw error;
  }
  try {
    recoverImport();
  } catch {
    // 已经提交，不能引导用户重试而重复导入。清单保留至下次启动或导入。
    log.warn('导入已提交，暂存文件清理将在下次启动或导入时重试');
  }
  return result;
}
