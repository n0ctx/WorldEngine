import { create } from 'zustand';
import { listDice } from '../api/dice.js';

const NO_DICE = [];
let rollKey = 0;

/**
 * 骰子的跨组件状态。
 *   diceByWorld  各世界的骰子配置：编辑页改完重新读取，输入框的骰子盘随之更新；
 *   armed        已点亮、下一次发送要掷的手动骰子；发送时取走，换故事线或换世界时清空；
 *   roll         正在播放的掷骰 { key, messageId, results, landed }。只由实时事件触发，刷新恢复不重播；
 *                停稳前消息下的记录先不显示点数。
 */
export const useDiceStore = create((set, get) => ({
  diceByWorld: {},
  worldId: null,
  armed: [],
  roll: null,
  async load(worldId) {
    const dice = await listDice(worldId);
    set((state) => ({ diceByWorld: { ...state.diceByWorld, [worldId]: dice } }));
  },
  toggle: (id) => set(({ armed }) => ({ armed: armed.includes(id) ? armed.filter((item) => item !== id) : [...armed, id] })),
  enterWorld: (worldId) => { if (get().worldId !== worldId) set({ worldId, armed: [] }); },
  disarm: () => { if (get().armed.length > 0) set({ armed: [] }); },
  playRoll: (record, messageId = null) => {
    const results = record?.results.filter((result) => !result.skipped) ?? [];
    if (results.length > 0) set({ roll: { key: ++rollKey, messageId, results, landed: false } });
  },
  landRoll: (key) => set(({ roll }) => (roll?.key === key ? { roll: { ...roll, landed: true } } : {})),
  endRoll: (key) => { if (get().roll?.key === key) set({ roll: null }); },
}));

export function useWorldDice(worldId) {
  return useDiceStore((state) => state.diceByWorld[worldId] ?? NO_DICE);
}

/**
 * 取走点亮的骰子用于一次发送。玩家消息没保存成功就还回去，不让玩家重新点一遍。
 * @returns {{ diceIds: string[], guard: (callbacks: object) => object, restore: () => void }}
 */
export function takeArmedDice() {
  const diceIds = useDiceStore.getState().armed;
  useDiceStore.getState().disarm();
  const restore = () => { if (diceIds.length > 0) useDiceStore.setState({ armed: diceIds }); };
  let saved = false;
  return {
    diceIds,
    restore,
    guard: (callbacks) => ({
      ...callbacks,
      onUserSaved: (id) => { saved = true; callbacks.onUserSaved?.(id); },
      onError: (err) => { if (!saved) restore(); callbacks.onError?.(err); },
    }),
  };
}
