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

  /** 只在内存中合并，由导入事务负责持久化；下次读取重新加载最终文件。 */
  function prepareImportConfig(patches) {
    const previous = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : null;
    const current = previous === null ? structuredClone(defaults) : JSON.parse(previous);
    if (previous !== null) normalizeLoadedConfig(current);
    const merged = patches.reduce(mergeConfigPatch, current);
    cached = null;
    return { previous, contents: JSON.stringify(merged, null, 2) };
  }

  return { getConfig, writeConfigFile, prepareImportConfig };
}
