/**
 * 末尾这一轮正文所依据的掷骰记录：写作空输入的结果记在正文上，其余记在玩家消息上。
 * 玩家消息改过、还没重掷时（stale）没有可用结果。
 *
 * @param {Array<{role:string, dice_rolls?:object|null}>} messages
 * @returns {{status:string, results:Array}|null}
 */
export function currentRoundDice(messages) {
  const user = messages.findLastIndex((message) => message.role === 'user');
  const reply = messages.slice(user + 1).findLast((message) => message.role === 'assistant');
  const record = reply?.dice_rolls ?? messages[user]?.dice_rolls ?? null;
  return record?.status === 'rolled' ? record : null;
}
