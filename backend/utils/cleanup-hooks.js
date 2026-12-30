/**
 * cleanup-hooks.js — 副作用资源删除钩子注册表
 *
 * 对外暴露：
 *   registerOnDelete(entity, fn)  → void
 *   runOnDelete(entity, id)       → Promise<void>
 *
 * 使用方式：
 *   仅在删除事务提交后通知观察者。资源清单由 commitDeletion 在事务内采集，
 *   不能依靠回调重新查询已删除的行。
 */

import { createLogger, formatMeta } from './logger.js';

const log = createLogger('cleanup');
export function hasDeleteObservers(entity) {
  return Boolean(hooks[entity]?.length);
}

const VALID_ENTITIES = ['world', 'character', 'session', 'message'];

/** @type {{ world: Function[], character: Function[], session: Function[], message: Function[] }} */
const hooks = {
  world: [],
  character: [],
  session: [],
  message: [],
};

/**
 * 注册删除钩子
 *
 * @param {'world'|'character'|'session'|'message'} entity
 * @param {(id: string) => Promise<void>} fn
 */
export function registerOnDelete(entity, fn) {
  if (!VALID_ENTITIES.includes(entity)) {
    throw new Error(`[cleanup-hooks] 未知 entity: ${entity}，必须是 ${VALID_ENTITIES.join(' | ')}`);
  }
  hooks[entity].push(fn);
}

/**
 * 执行指定 entity 的所有删除钩子
 * 单个钩子抛错只 warn，不中断后续钩子，不向上抛
 *
 * @param {'world'|'character'|'session'|'message'} entity
 * @param {string} id
 * @returns {Promise<void>}
 */
export async function runOnDelete(entity, id) {
  const fns = hooks[entity] ?? [];
  for (const fn of fns) {
    try {
      await fn(id);
    } catch (err) {
      log.warn(`HOOK FAIL  ${formatMeta({ entity, id, error: err.message })}`);
    }
  }
}
