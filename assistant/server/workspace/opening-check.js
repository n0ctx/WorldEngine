// 按初始值推演开场：哪些 state 条目一开局就生效。
// 可能是有意的（分级条目总有一级对应开场），所以只在校对时提出来问，不算错误。

import { evaluateCondition } from '../../../backend/prompts/entry-matcher.js';

// 角色层状态每个角色各有初始值，逐个角色推演；世界层和玩家层只有一份
function openingStates(fields) {
  const rounds = Math.max(1, ...fields.map((f) => f.initial.length));
  return Array.from({ length: rounds }, (_, i) => new Map(fields.map((f) => [f.name, f.initial[i] ?? f.initial[0]])
    .filter(([, value]) => value != null)));
}

export function openingNotes({ entries, fields, conditions }) {
  const states = openingStates(fields);
  const active = entries.filter((entry) => {
    const own = conditions.filter((c) => c.entry_id === entry.id);
    const check = entry.condition_logic === 'OR' ? 'some' : 'every';
    return own.length > 0 && states.some((state) => own[check]((c) => evaluateCondition(c, state)));
  });
  return active.length > 0
    ? [`- 按初始值，这些条目一开局就生效：${active.map((e) => `「${e.title}」`).join('')}。其中要玩到后面才该出现的，用 update 改条件或初始值`] : [];
}
