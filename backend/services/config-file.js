import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

function fileVersion({ dev, ino, size, mtimeMs }) {
  return [dev, ino, size, mtimeMs].join(':');
}

// 在同一目录暂存；rename 后不再执行可能抛错的操作，以便导入能确定是否需要恢复。
function replaceConfigFile(configPath, contents) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const tmpPath = `${configPath}.${randomUUID()}.tmp`;
  const fd = fs.openSync(tmpPath, 'wx');
  try {
    try {
      fs.writeFileSync(fd, contents);
    } finally {
      fs.closeSync(fd);
    }
    const version = fileVersion(fs.statSync(tmpPath));
    fs.renameSync(tmpPath, configPath);
    return version;
  } catch (error) {
    fs.rmSync(tmpPath, { force: true });
    throw error;
  }
}

export function createConfigFile(configPath, defaults, normalizeLoadedConfig, mergeConfigPatch) {
  // 解析、迁移后的配置，按文件身份和时间失效：本进程写入时直接更新，文件被外部改动后下次读取重新解析
  let cached = null;

  function writeConfigFile(config) {
    const copy = structuredClone(config);
    const contents = JSON.stringify(config, null, 2);
    const version = replaceConfigFile(configPath, contents);
    cached = { version, config: copy };
    return contents;
  }

  /**
   * 读取当前配置，不存在则初始化默认配置并写入文件；每次返回独立副本，调用方可随意修改
   */
  function getConfig() {
    const stat = fs.statSync(configPath, { throwIfNoEntry: false });
    if (!stat) {
      writeConfigFile(defaults);
    } else if (cached?.version !== fileVersion(stat)) {
      const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      if (normalizeLoadedConfig(config)) {
        writeConfigFile(config);
      } else {
        cached = { version: fileVersion(stat), config };
      }
    }
    return structuredClone(cached.config);
  }

  /** 导入最后一步：按原顺序合并，写一次；返回 SQLite 提交失败时的恢复操作。 */
  function applyImportConfig(patches) {
    const previous = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : null;
    const current = previous === null ? structuredClone(defaults) : JSON.parse(previous);
    if (previous !== null) normalizeLoadedConfig(current);
    const merged = patches.reduce(mergeConfigPatch, current);
    const contents = writeConfigFile(merged);
    return () => {
      cached = null;
      if (fs.readFileSync(configPath, 'utf8') !== contents) throw new Error('配置已被其他程序修改，未覆盖');
      if (previous === null) fs.unlinkSync(configPath);
      else replaceConfigFile(configPath, previous);
    };
  }

  return { getConfig, writeConfigFile, applyImportConfig };
}
