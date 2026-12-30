// 世界 Prompt 条目。
//
// 后端补齐：所属世界、未写 trigger 时按有无 conditions / keywords 推断、默认参数；
// 校验触发类型所需内容齐全、条件引用的字段真实存在（含同一批里即将新建的字段）。

import { getWorldEntryById, getAllWorldEntries } from '../../../backend/db/queries/prompt-entries.js';
import { listConditionsByEntry } from '../../../backend/db/queries/entry-conditions.js';
import { updateWorldPromptEntry, reorderWorldPromptEntries } from '../../../backend/services/prompt-entries.js';

import { normalizeProposal } from '../normalize-proposal.js';
import { applyProposal } from '../apply-proposal.js';
import { claimName, compact, fail, parseFields, requireObjectKeys, requireText } from './common.js';
import { bool, intAtLeast, oneOf, stringList, text } from './coerce.js';
import { CONDITION_PATCH, conditionList, resolveConditions } from './conditions.js';
import { pendingFieldOps } from './fields.js';
import { applyStep } from './step.js';

const TRIGGERS = ['always', 'keyword', 'llm', 'state'];
const KEYWORD_SCOPES = { user: 'user', assistant: 'assistant', both: 'user,assistant' };
const LOGIC = oneOf(['AND', 'OR'], { upper: true });

const ENTRY_SPEC = {
  title: text,
  content: text,
  trigger: oneOf(TRIGGERS),
  description: text,
  keywords: stringList,
  keyword_logic: LOGIC,
  keyword_scope: oneOf(Object.keys(KEYWORD_SCOPES)),
  active_turns: intAtLeast(0),
  token: intAtLeast(0),
  conditions: conditionList,
  condition_logic: LOGIC,
  enabled: bool,
  order: intAtLeast(1),
};
export const ENTRY_FIELDS = Object.keys(ENTRY_SPEC);
const PROPOSAL_KEYS = ['title', 'content', 'description', 'keywords', 'keyword_logic', 'active_turns', 'token', 'condition_logic'];

export function loadEntry(id) {
  const entry = getWorldEntryById(id);
  if (!entry) fail(`条目 entry:${id} 不存在；read("entries") 查看当前世界条目`);
  return entry;
}

function conditionsOf(entry) {
  return listConditionsByEntry(entry.id).map((c) => ({ field: c.target_field, op: c.operator, value: c.value }));
}

const isDisabled = (entry) => entry.enabled === 0 || entry.enabled === false;

export function viewEntry(entry) {
  const isKeyword = entry.trigger_type === 'keyword';
  const isState = entry.trigger_type === 'state';
  return compact({
    ref: `entry:${entry.id}`,
    title: entry.title,
    trigger: entry.trigger_type,
    order: getAllWorldEntries(entry.world_id).findIndex((e) => e.id === entry.id) + 1,
    enabled: isDisabled(entry) ? false : undefined,
    description: entry.description,
    keywords: isKeyword ? entry.keywords : undefined,
    keyword_logic: isKeyword && entry.keyword_logic === 'AND' ? 'AND' : undefined,
    keyword_scope: isKeyword && entry.keyword_scope !== 'user,assistant' ? entry.keyword_scope : undefined,
    active_turns: isKeyword && entry.active_turns !== 1 ? entry.active_turns : undefined,
    token: entry.token !== 1 ? entry.token : undefined,
    conditions: isState ? conditionsOf(entry) : undefined,
    condition_logic: isState && entry.condition_logic === 'OR' ? 'OR' : undefined,
    content: entry.content,
  });
}

/** 条目目录，按生效顺序排列 */
export function listEntries(worldId) {
  return getAllWorldEntries(worldId).map((e) => compact({
    ref: `entry:${e.id}`,
    title: e.title,
    trigger: e.trigger_type,
    enabled: isDisabled(e) ? false : undefined,
    keywords: e.trigger_type === 'keyword' ? e.keywords : undefined,
  }));
}

function inferTrigger(data) {
  if (data.conditions?.length > 0) return 'state';
  if (data.keywords?.length > 0) return 'keyword';
  return 'always';
}

// 最终状态（当前值 + 本次修改）必须能触发，否则条目永远不会生效。
function assertTriggerComplete(final) {
  if (final.trigger === 'keyword' && !(final.keywords?.length > 0)) fail('trigger=keyword 需要非空 keywords');
  if (final.trigger === 'state' && !(final.conditions?.length > 0)) fail('trigger=state 需要非空 conditions');
  if (final.trigger === 'llm' && !String(final.description ?? '').trim()) {
    fail('trigger=llm 需要 description（模型据此判断何时注入）');
  }
}

// 写了 conditions 时换成归一后的条件；没写时不加这个键，否则会清空已有条件。
function withConditions(worldId, input, ctx, kept) {
  return input.conditions ? { ...input, conditions: resolveConditions(worldId, input.conditions, ctx, kept) } : input;
}

function toEntryOp(data) {
  const op = {};
  for (const key of PROPOSAL_KEYS) {
    if (key in data) op[key] = data[key];
  }
  if ('trigger' in data) op.trigger_type = data.trigger;
  if ('keyword_scope' in data) op.keyword_scope = KEYWORD_SCOPES[data.keyword_scope];
  if ('conditions' in data) {
    op.conditions = data.conditions.map((c) => ({ target_field: c.field, operator: String(c.op).trim(), value: String(c.value ?? '') }));
  }
  return op;
}

// 同一批里即将新建的字段只用于校验条件引用，落库时由它们各自的步骤写入。
function entryProposal(worldId, op, ctx) {
  const proposal = normalizeProposal({
    type: 'world-card', operation: 'update', entityId: worldId, entryOps: [op], stateFieldOps: pendingFieldOps(worldId, ctx),
  });
  return { ...proposal, stateFieldOps: [] };
}

// 启用状态与位置不经提案层，直接走条目服务。
function placeEntry(worldId, id, input) {
  if ('enabled' in input) updateWorldPromptEntry(id, { enabled: input.enabled ? 1 : 0 });
  if (!('order' in input)) return;
  const ids = getAllWorldEntries(worldId).map((e) => e.id).filter((entryId) => entryId !== id);
  ids.splice(Math.min(input.order - 1, ids.length), 0, id);
  reorderWorldPromptEntries(worldId, ids);
}

export function planCreateEntry(worldId, data, ctx) {
  const given = parseFields(data, ENTRY_SPEC, 'entry', { keywords: { current: () => [] }, conditions: { current: () => [], ...CONDITION_PATCH } });
  requireText(given.title, 'title');
  requireText(given.content, 'content');
  claimName(ctx, 'entry', given.title, getAllWorldEntries(worldId).map((e) => [e.title, e.id]));
  const input = withConditions(worldId, given, ctx);
  const trigger = input.trigger ?? inferTrigger(input);
  assertTriggerComplete({ ...input, trigger });
  const proposal = entryProposal(worldId, { op: 'create', ...toEntryOp({ ...input, trigger }) }, ctx);
  return async () => {
    const { createdEntryIds: [id] } = await applyProposal(proposal);
    placeEntry(worldId, id, input);
    return `已创建 entry:${id}（${input.title}，trigger=${trigger}）`;
  };
}

export function planUpdateEntry(id, data, ctx) {
  const entry = loadEntry(id);
  const current = {
    trigger: entry.trigger_type,
    keywords: entry.keywords,
    description: entry.description,
    conditions: entry.trigger_type === 'state' ? conditionsOf(entry) : [],
  };
  const input = withConditions(entry.world_id, parseFields(data, ENTRY_SPEC, 'entry', {
    keywords: { current: () => current.keywords },
    conditions: { current: () => current.conditions, ...CONDITION_PATCH },
  }), ctx, current.conditions);
  requireObjectKeys(input, 'entry 没有要修改的字段');
  // 给常驻条目补关键词 / 给非状态条目补条件时，顺带切换触发类型，否则新内容不会生效。
  if (!('trigger' in input)) {
    if (input.conditions?.length > 0 && current.trigger !== 'state') input.trigger = 'state';
    else if (input.keywords?.length > 0 && current.trigger === 'always') input.trigger = 'keyword';
  }
  assertTriggerComplete({ ...current, ...input });
  const op = toEntryOp(input);
  const proposal = Object.keys(op).length > 0 ? entryProposal(entry.world_id, { op: 'update', id, ...op }, ctx) : null;
  return async () => {
    if (proposal) await applyProposal(proposal);
    placeEntry(entry.world_id, id, input);
    return `已更新 entry:${id}${input.trigger && input.trigger !== current.trigger ? `（trigger 改为 ${input.trigger}）` : ''}`;
  };
}

export function planRemoveEntry(id) {
  const entry = loadEntry(id);
  const proposal = normalizeProposal({ type: 'world-card', operation: 'update', entityId: entry.world_id, entryOps: [{ op: 'delete', id }] });
  return applyStep(proposal, `已删除 entry:${id}（${entry.title}）`);
}
