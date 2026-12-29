import fs from 'node:fs';
import path from 'node:path';
import { exclusive, stat, remove, fileDigest } from './import-file-ops.js';
import { CONFIG_PATH } from './config.js';

function configPaths(id) {
  return { backup: `${CONFIG_PATH}.${id}.old`, tmp: `${CONFIG_PATH}.${id}.tmp` };
}

export function publishConfig(id, config, expected) {
  const { backup, tmp } = configPaths(id);
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  if (config.previous !== null) fs.writeFileSync(backup, config.previous, exclusive);
  fs.writeFileSync(tmp, config.contents, exclusive);
  if (fileDigest(CONFIG_PATH) !== expected) throw new Error('配置已被其他程序修改，未覆盖');
  fs.renameSync(tmp, CONFIG_PATH);
}

export function recoverConfig(id, config, committed) {
  const { backup, tmp } = configPaths(id);
  const archive = `${backup}.conflict`;
  if (committed || stat(tmp)) {
    remove(tmp);
    remove(backup);
    return false;
  }
  // 归档成功就是冲突处理完成的标记，之后的任何外部版本都不应再次回滚。
  if (config.before !== null && fileDigest(archive) === config.before) return true;
  const current = fileDigest(CONFIG_PATH);
  if (current === config.after) {
    if (config.before === null) fs.unlinkSync(CONFIG_PATH);
    else {
      if (fileDigest(backup) !== config.before) throw new Error('导入前的配置备份已损坏，未覆盖当前配置');
      fs.renameSync(backup, CONFIG_PATH);
    }
  } else if (current !== config.before && config.before !== null) {
    // 保留外部修改及原配置。归档后再次中断时仍可辨认这次冲突。
    if (fileDigest(backup) === config.before) {
      if (stat(archive)) throw new Error('导入前的配置归档已存在，未覆盖');
      fs.renameSync(backup, archive);
      return true;
    }
  }
  remove(backup);
  return false;
}
