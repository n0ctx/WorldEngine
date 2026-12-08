import useStore from '../../frontend/src/core/state/index.js';
import { getWorld } from '../../frontend/src/core/api/worlds.js';
import { getCharacter } from '../../frontend/src/core/api/characters.js';
import { getConfig } from '../../frontend/src/core/api/config.js';
import { useAssistantStore } from './useAssistantStore.js';
import { fetchTask, recoverTask } from './api.js';

export async function loadAssistantContext(worldId, characterId) {
  try {
    const [world, character, config] = await Promise.all([
      worldId ? getWorld(worldId).catch(() => null) : null,
      characterId ? getCharacter(characterId).catch(() => null) : null,
      getConfig().catch(() => null),
    ]);
    return { worldId, characterId, world, character, config };
  } catch {
    // 上下文拉取失败不阻断发送。
    return { worldId, characterId };
  }
}

// 恢复查询发出后，发送、清空或切换页面都可能让这份快照过时。
export function recoveryIsCurrent(initial, recovery, abortRef) {
  const current = useAssistantStore.getState();
  const page = useStore.getState();
  return !abortRef.current && current.isOpen && current.taskId === initial.taskId
    && current.status === initial.status && current.messages === initial.messages
    && page.currentWorldId === recovery.currentWorldId && page.currentCharacterId === recovery.currentCharacterId;
}

export async function loadRecoveryTask({ taskId, currentWorldId, currentCharacterId }, isStillCurrent) {
  const existing = taskId ? await fetchTask(taskId).catch(() => null) : null;
  if (existing || !isStillCurrent()) return { task: existing, mode: 'existing' };
  // 按当前世界 / 角色严格匹配，避免串台。
  const task = await recoverTask({ worldId: currentWorldId ?? null, characterId: currentCharacterId ?? null }).catch(() => null);
  return { task, mode: 'latest' };
}
