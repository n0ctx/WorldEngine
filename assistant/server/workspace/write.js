// 写入类操作（create / update / set_state / delete）：把每一项分发到对应资源的校验函数，再交给批量执行。

import { getWorldById } from '../../../backend/services/worlds.js';

import { fail } from './common.js';
import { parseRef, worldIdOf } from './refs.js';
import { planCreateWorld, planUpdateWorld, planRemoveWorld } from './world.js';
import { planCreateEntry, planUpdateEntry, planRemoveEntry } from './entries.js';
import { planCreateField, planUpdateField, planRemoveField } from './fields.js';
import {
  loadPersona, planCreateCharacter, planUpdateCharacter, planRemoveCharacter,
  planCreatePersona, planUpdatePersona, planRemovePersona,
} from './cards.js';
import {
  planCreateCss, planUpdateCss, planRemoveCss, planCreateRegex, planUpdateRegex, planRemoveRegex,
} from './style.js';
import { planCreateDie, planUpdateDie, planRemoveDie } from './dice.js';
import { planUpdateConfig } from './config.js';
import { runBatch } from './batch.js';
import { MAX_BATCH_ITEMS, MAX_DELETE_REFS } from './limits.js';

export const CREATE_KINDS = ['world', 'entry', 'field', 'character', 'persona', 'dice', 'css', 'regex'];
// 同一批里的校验与落库顺序：字段先于引用它的条目、骰子和卡片；骰子排在玩家卡之后，回执里的概率才按新的初始值算。
const KIND_RANK = { field: 0, entry: 1, css: 2, regex: 2, persona: 3, character: 4, dice: 4 };
const rankOfKind = (kind) => KIND_RANK[kind] ?? 5;
const kindOfRef = (rawRef) => String(rawRef ?? '').trim().split(/[:@]/)[0];

// world 可选，指定资源建在哪个世界；省略时用当前世界。
function planCreate(session, { kind, data }, world, ctx) {
  const worldRef = world ? { worldId: String(world).replace(/^world:/, '') } : null;
  const targetWorld = () => worldIdOf(worldRef, session);
  switch (kind) {
    case 'world': return planCreateWorld(session, data);
    case 'entry': return planCreateEntry(targetWorld(), data, ctx);
    case 'field': return planCreateField(targetWorld(), data, ctx);
    case 'character': return planCreateCharacter(targetWorld(), data, ctx);
    case 'persona': return planCreatePersona(targetWorld(), data, ctx);
    case 'dice': return planCreateDie(targetWorld(), data, ctx);
    case 'css': return planCreateCss(data);
    case 'regex': return planCreateRegex(data, worldRef ? targetWorld() : session.worldId);
    default: return fail(`kind 只能是 ${CREATE_KINDS.join(' / ')}`);
  }
}

const createItems = (session, items, world) => runBatch(items, {
  verb: '已创建',
  max: MAX_BATCH_ITEMS,
  labelOf: (item) => `${item?.kind ?? '?'}${labelOfData(item?.data)}`,
  rankOf: (item) => rankOfKind(item?.kind),
  keepValid: true,
  plan: (item, ctx) => planCreate(session, item ?? {}, world, ctx),
});

// 重发时世界已经建好：沿用它，不再建一个同名的。
async function ensureWorld(session, item) {
  const built = session.builtWorldId ? getWorldById(session.builtWorldId) : null;
  if (built && built.name === item.data?.name) {
    session.worldId = built.id;
    return `沿用刚建好的 world:${built.id}（${built.name}）`;
  }
  return createItems(session, [item]);
}

// 其余各项要等世界建好才能校验，所以世界先单独落库；后面有失败时也要告诉模型世界已经在了。
async function createWithWorld(session, items) {
  const worlds = items.filter((item) => item?.kind === 'world');
  if (worlds.length > 1) fail('一次只能建一个世界；把第二个世界和它的内容放进下一次 create');
  const receipt = await ensureWorld(session, worlds[0]);
  const rest = items.filter((item) => item?.kind !== 'world');
  if (rest.length === 0) return receipt;
  try {
    return `${receipt}\n${await createItems(session, rest)}`;
  } catch (err) {
    err.message = `${err.message}\n${receipt}；重发时不用再写 world，序号从 world 之外的第一项数起`;
    err.partial = true;
    throw err;
  }
}

export async function createWorkspaceResources(session, items, world) {
  const hasWorld = Array.isArray(items) && items.some((item) => item?.kind === 'world');
  if (hasWorld && items.length > MAX_BATCH_ITEMS) fail(`一次最多 ${MAX_BATCH_ITEMS} 项，收到 ${items.length} 项；请拆成多次调用（未写入任何内容）`);
  return hasWorld ? createWithWorld(session, items) : createItems(session, items, world);
}

function labelOfData(data) {
  const name = data?.name ?? data?.title ?? data?.label;
  return typeof name === 'string' && name ? `「${name}」` : '';
}

function planUpdate(session, { ref: rawRef, data, invalid }, ctx) {
  if (invalid) fail(invalid);
  const ref = parseRef(rawRef);
  if (ref.list) fail('update 需要单个资源的 ref，不能是列表');
  switch (ref.kind) {
    case 'world': return planUpdateWorld(ref.id ?? worldIdOf(ref, session), data);
    case 'entry': return planUpdateEntry(ref.id, data, ctx);
    case 'field': return planUpdateField(worldIdOf(ref, session), ref, data, ctx);
    case 'character': return planUpdateCharacter(ref.id, data, ctx);
    case 'persona': return planUpdatePersona(loadPersona(ref, ref.worldId ?? session.worldId), data, ctx);
    case 'dice': return planUpdateDie(ref.id, data, ctx);
    case 'css': return planUpdateCss(ref.id, data);
    case 'regex': return planUpdateRegex(ref.id, data, ref.worldId ? worldIdOf(ref, session) : session.worldId);
    case 'config': return planUpdateConfig(data);
    default: return fail(`${ref.kind} 不支持修改`);
  }
}

export function updateWorkspaceResources(session, items) {
  return runBatch(items, {
    verb: '已更新',
    max: MAX_BATCH_ITEMS,
    labelOf: (item) => String(item?.ref ?? '?'),
    rankOf: (item) => rankOfKind(kindOfRef(item?.ref)),
    plan: (item, ctx) => planUpdate(session, item ?? {}, ctx),
  });
}

// set_state 是 update 的 state 字段的专用入口，只接受角色卡与玩家卡。
export async function setWorkspaceStates(session, items) {
  return updateWorkspaceResources(session, items.map((item) => {
    const kind = kindOfRef(item?.ref);
    if (kind !== 'character' && kind !== 'persona') {
      return { ref: item?.ref, invalid: 'set_state 只用于 character:<id> 或 persona[:id]；世界层字段的初始值请用 update field:world.<字段> 的 default' };
    }
    return { ref: item.ref, data: { state: item.values } };
  }));
}

function planRemove(session, rawRef, ctx) {
  const ref = parseRef(rawRef);
  if (ref.list) fail('delete 需要单个资源的 ref，不能是列表');
  switch (ref.kind) {
    case 'world': return planRemoveWorld(session, ref.id ?? worldIdOf(ref, session));
    case 'entry': return planRemoveEntry(ref.id);
    case 'field': return planRemoveField(worldIdOf(ref, session), ref);
    case 'character': return planRemoveCharacter(ref.id);
    case 'persona': return planRemovePersona(loadPersona(ref, ref.worldId ?? session.worldId), ctx);
    case 'dice': return planRemoveDie(ref.id);
    case 'css': return planRemoveCss(ref.id);
    case 'regex': return planRemoveRegex(ref.id);
    default: return fail(`${ref.kind} 不支持删除`);
  }
}

export function removeWorkspaceResources(session, refs) {
  return runBatch(refs, {
    verb: '已删除',
    max: MAX_DELETE_REFS,
    labelOf: (rawRef) => String(rawRef ?? '?'),
    plan: (rawRef, ctx) => planRemove(session, rawRef, ctx),
  });
}
