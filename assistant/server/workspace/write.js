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
    case 'css': return planCreateCss(data, ctx);
    case 'regex': return planCreateRegex(data, worldRef ? targetWorld() : session.worldId, ctx);
    default: return fail(`kind 只能是 ${CREATE_KINDS.join(' / ')}`);
  }
}

const createLabel = (item) => `${item?.kind ?? '?'}${labelOfData(item?.data)}`;
const sameName = (world, name) => world.name.trim() === String(name ?? '').trim();

const createItems = (session, items, { world, worldReceipt } = {}) => runBatch(items, {
  verb: '已创建',
  max: MAX_BATCH_ITEMS,
  labelOf: createLabel,
  rankOf: (item) => rankOfKind(item?.kind),
  keepValid: true,
  plan: (item, ctx) => (worldReceipt && item?.kind === 'world' ? async () => worldReceipt : planCreate(session, item ?? {}, world, ctx)),
});

// 重发时世界已经建好（这次运行里，或同一对话的上一次运行里）：沿用并更新它，不再建一个同名的。
async function ensureWorld(session, data) {
  const built = session.builtWorldId ? getWorldById(session.builtWorldId) : null;
  if (!built || !sameName(built, data?.name)) return planCreateWorld(session, data)();
  await planUpdateWorld(built.id, data)();
  session.worldId = built.id;
  session.reviewWorldId = built.id;
  return `已创建 world:${built.id}（${built.name}，之前已建好，沿用并按这次的内容更新）`;
}

// 其余各项要等世界建好才能校验，所以世界先单独落库，再和其余各项一起出回执。
async function createWithWorld(session, items) {
  const index = items.findIndex((item) => item?.kind === 'world');
  if (items.some((item, i) => i !== index && item?.kind === 'world')) fail('一次只能建一个世界；把第二个世界和它的内容放进下一次 create');
  let worldReceipt;
  try {
    worldReceipt = await ensureWorld(session, items[index].data);
  } catch (err) {
    if (items.length === 1) throw err;
    fail(`整批未写入（共 ${items.length} 项，1 项有问题）：第 ${index + 1} 项 ${createLabel(items[index])}：${err.message}`);
  }
  return createItems(session, items, { worldReceipt });
}

export async function createWorkspaceResources(session, items, world) {
  const hasWorld = Array.isArray(items) && items.some((item) => item?.kind === 'world');
  if (hasWorld && items.length > MAX_BATCH_ITEMS) fail(`一次最多 ${MAX_BATCH_ITEMS} 项，收到 ${items.length} 项；请拆成多次调用（未写入任何内容）`);
  return hasWorld ? createWithWorld(session, items) : createItems(session, items, { world });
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
