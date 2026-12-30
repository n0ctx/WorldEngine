import { withDiceRolled } from '../utils/round-dice.js';

// 各类事件对任务快照的改动
export const SNAPSHOT_PATCHES = {
  entries_activated: (_task, { entries }) => ({ activatedEntries: Array.isArray(entries) ? entries : [] }),
  dice_rolled: (task, payload) => ({ messages: withDiceRolled(task.messages, payload) }),
  error: (_task, { error }) => ({ status: 'failed', error: error || 'stream failed' }),
};
