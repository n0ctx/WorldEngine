// 暴露给写卡助手的工具。参数只含需要模型创作或判断的内容，其余由工作区补齐。

import { CREATE_KINDS, FIND_KINDS, MAX_BATCH_ITEMS } from '../workspace/index.js';
import { REF_HELP } from '../workspace/refs.js';
import { WRITE_TOOLS } from '../tool-meta.js';
import { createLogger, formatMeta } from '../../../backend/utils/logger.js';
import { wrapToolEvents } from './adapter.js';
import { DATA_FIELDS_HELP } from './data-help.js';
import { buildWebTools } from './web-tools.js';
import { parseJsonArg } from './json-args.js';

const log = createLogger('as-tools', 'cyan');

// 底层用的内部字段名 → 模型在 data 里写的字段名。
const INTERNAL_NAMES = {
  table_columns: 'columns',
  enum_options: 'options',
  min_value: 'min',
  max_value: 'max',
  default_value: 'default',
  nearby_enabled: 'nearby',
  field_key: 'key',
  target_field: 'field',
  trigger_type: 'trigger',
  operator: 'op',
};
const INTERNAL_NAME_RE = new RegExp(`\\b(${Object.keys(INTERNAL_NAMES).join('|')})\\b`, 'g');

// 底层校验报错带有内部结构前缀和内部字段名，换成模型自己写的写法，便于它对上并改正。
function humanizeError(message) {
  return String(message ?? '未知错误')
    .replace(/提案格式错误：/g, '')
    .replace(/提案校验失败，未做任何改动（validate-all-then-apply）：\n?/g, '')
    .replace(/(entryOps|stateFieldOps|stateValueOps)\[\d+\]\.?/g, '')
    .replace(/changes\./g, '')
    .replace(INTERNAL_NAME_RE, (name) => INTERNAL_NAMES[name]);
}

// 程序自身的错误不是参数问题：如实告诉模型，避免它反复改参数重试。
function toFailure(err) {
  if (err instanceof TypeError || err instanceof ReferenceError) {
    log.error(`TOOL_INTERNAL_ERROR  ${formatMeta({ error: err.message, stack: err.stack })}`);
    return { success: false, error: `工具内部错误（${err.message}），不是参数问题；请换一种做法或告知用户` };
  }
  return { success: false, error: humanizeError(err?.message), ...(err?.partial ? { partial: true } : {}) };
}

// data / values / items 写成 JSON 文本时按 JSON 解析；像 JSON 却解析不了的直接报错。
function parsed(value) {
  const result = parseJsonArg(value);
  if (result.error) throw new Error(result.error);
  return result.value;
}

// 参数里有字被略去时，附在写入回执后
const repairNote = (args) => {
  const note = [args.items, args.data, args.values, args.edits].map((value) => parseJsonArg(value).note).find(Boolean);
  return note ? `\n（${note}；若影响文意，用 edit 改正）` : '';
};

// 模型有时把字段直接写在顶层而不是 data 里：没给 data 时，把其余顶层字段当作 data。
function dataOf({ data, ...rest }, reserved) {
  if (data !== undefined) return parsed(data);
  const extra = Object.fromEntries(Object.entries(rest).filter(([key]) => !reserved.includes(key)));
  return Object.keys(extra).length > 0 ? extra : undefined;
}

const kindOf = (ref) => String(ref ?? '').split(/[:@]/)[0];

// 批量调用的摘要与涉及的资源类型，如 { summary: 'entry×3 field×2', target: 'entry', targets: ['entry', 'field'] }。
function describeBatch(kinds) {
  const counts = new Map();
  for (const kind of kinds) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const targets = [...counts.keys()];
  return { summary: targets.map((kind) => `${kind}×${counts.get(kind)}`).join(' '), target: targets[0], targets };
}

// 按资源归拢替换。ref 写在顶层、每个 items 上或每处 edits 上都认。
function editGroups({ ref, edits, items, ...single }) {
  const rows = [parsed(items) ?? []].flat();
  const listed = rows.length > 0 ? rows : [parsed(edits) ?? single].flat();
  const groups = new Map();
  for (const row of listed) {
    for (const edit of [parsed(row?.edits) ?? row].flat()) {
      const target = edit?.ref ?? row?.ref ?? ref;
      groups.set(target, [...(groups.get(target) ?? []), edit]);
    }
  }
  return [...groups].map(([target, list]) => ({ ref: target, edits: list }));
}

function defineTool(name, description, properties, required, run, describe) {
  return {
    type: 'function',
    function: { name, description, parameters: { type: 'object', properties, required } },
    describe,
    recordResult: WRITE_TOOLS.has(name),
    execute: async (args = {}) => {
      try {
        const result = await run(args ?? {});
        return WRITE_TOOLS.has(name) ? `${result}${repairNote(args ?? {})}` : result;
      } catch (err) {
        return toFailure(err);
      }
    },
  };
}

const DESIGN_SCHEMA = {
  ...Object.fromEntries(['基调', '不要', '乐趣', '玩家做什么', '眼前的事', '人物', '招牌玩法', '往后', '核心状态'].map((item) => [item, { type: 'string' }])),
  共同事实: { type: 'array', items: { type: 'string' } },
};
const label = (data) => data?.name ?? data?.title ?? data?.label ?? '';
const ITEMS_SCHEMA = (itemProperties, required, description) => ({
  type: 'array', description, items: { type: 'object', properties: itemProperties, required },
});

// 总案和要建的内容可以同一次给，也可以只给总案（改总案）
function createWithDesign(workspace, args) {
  // 总案只作参考，写坏了也不连累要建的内容
  const { value: design } = parseJsonArg(args.design);
  const items = parsed(args.items);
  const hasDesign = design && typeof design === 'object' && !Array.isArray(design);
  if (hasDesign) workspace.setDesign(design, args.kind === 'world' || [items ?? []].flat().some((item) => item?.kind === 'world'));
  const data = dataOf(args, ['kind', 'world', 'items', 'design']);
  if (hasDesign && items === undefined && args.kind === undefined && data === undefined) return workspace.reviseDesign();
  if (items !== undefined) return workspace.createMany(items, args.world);
  return workspace.create(args.kind, data, args.world);
}

export function buildTools(workspace, { signal } = {}) {
  return [
    defineTool(
      'read',
      `读取资源或列表，返回当前内容。读一个写 ref；一次读多个写 refs（最多 20 个）。${REF_HELP}`,
      {
        ref: { type: 'string', description: '资源引用，如 world、entry:<id>、field:persona.生命、characters、doc:world' },
        refs: { type: 'array', items: { type: 'string' }, description: '一次读多个：["world", "entry:<id>", "character:<id>"]' },
        full: { type: 'boolean', description: '读 entries / characters / personas / dice 列表时带上每一项的完整内容' },
        filter: { type: 'string', description: '读列表时只保留包含这段文字的项' },
        offset: { type: 'integer', description: '内容被截断时，从这个位置继续读' },
      },
      [],
      (args) => {
        const refs = parsed(args.refs);
        if (refs !== undefined) return workspace.readMany(refs);
        return workspace.read(args.ref, { full: args.full === true || args.full === 'true', filter: args.filter, offset: Number(args.offset) || 0 });
      },
      ({ ref, refs }) => (refs !== undefined ? { summary: describeBatch(parsed(refs).map(kindOf)).summary } : { summary: ref }),
    ),
    defineTool(
      'create',
      `新建资源，返回新资源的 ref。建一个写 kind + data；一次建多个写 items（最多 ${MAX_BATCH_ITEMS} 项，合格的写入，不合格的退回，只需重发退回的）。`
        + `顺序不限：world 和字段先建，条目条件、骰子 faces、卡片 state 可以引用同批的字段，其余各项建在同批的 world 里。data 可用字段：\n${DATA_FIELDS_HELP}`,
      {
        design: {
          type: 'object',
          description: '从零搭世界时先写的总案，写法见 doc:design；不会存进世界，只用来定方向和核对。之后要改总案，只传 design 里改动的项',
          properties: DESIGN_SCHEMA,
        },
        kind: { type: 'string', enum: CREATE_KINDS },
        data: { type: 'object', description: '新资源的内容' },
        items: ITEMS_SCHEMA(
          { kind: { type: 'string', enum: CREATE_KINDS }, data: { type: 'object' } },
          ['kind', 'data'],
          '一次建多个：[{ kind, data }, …]',
        ),
        world: { type: 'string', description: '建在哪个世界，省略则为当前世界' },
      },
      [],
      (args) => createWithDesign(workspace, args),
      ({ kind, data, items }) => (items !== undefined
        ? describeBatch(parsed(items).map((item) => item.kind))
        : { summary: kind ? `${kind} ${label(parsed(data))}`.trim() : '总案', target: kind }),
    ),
    defineTool(
      'update',
      `修改资源，data 只写要改的字段（字段同 create）。改一个写 ref + data；一次改多个写 items（最多 ${MAX_BATCH_ITEMS} 项，先全部校验，有一项不合格就整批不写）。`
        + '列表字段（keywords、conditions、options、columns，以及 profile / state 里的列表）写数组是整体替换，写 { add: […], remove: […] } 是增删单项。'
        + '骰子的 bands 按档合并：只写要改的档，写 null 删掉该档。条目和骰子另可写 enabled（是否启用）和 order（从 1 开始的位置）。',
      {
        ref: { type: 'string' },
        data: { type: 'object', description: '要修改的字段' },
        items: ITEMS_SCHEMA({ ref: { type: 'string' }, data: { type: 'object' } }, ['ref', 'data'], '一次改多个：[{ ref, data }, …]'),
      },
      [],
      (args) => {
        const items = parsed(args.items);
        if (items !== undefined) return workspace.updateMany(items);
        return workspace.update(args.ref, dataOf(args, ['ref', 'items']));
      },
      ({ ref, items }) => (items !== undefined
        ? describeBatch(parsed(items).map((item) => kindOf(item.ref)))
        : { summary: ref, target: kindOf(ref) }),
    ),
    defineTool(
      'edit',
      '替换资源某个长文本字段里的一段原文（如 content、system_prompt、first_message；CSS 片段的正文字段也叫 content）。'
        + 'old_text 照抄原文，默认必须只出现一次；要把所有出现处都换掉加 replace_all: true。同一资源改多处写 edits；一次改多个资源写 items: [{ ref, edits }]。对得上的写入，对不上的逐处退回，只需重发退回的。字段目前为空时用 update。',
      {
        ref: { type: 'string' },
        field: { type: 'string', description: '文本字段名；档案与全局设置可写点路径，如 profile.出身、骰子某一档的 bands.1-5、writing.global_system_prompt' },
        old_text: { type: 'string' },
        new_text: { type: 'string' },
        replace_all: { type: 'boolean' },
        edits: ITEMS_SCHEMA(
          { field: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' }, replace_all: { type: 'boolean' } },
          ['field', 'old_text', 'new_text'],
          '同一资源改多处：[{ field, old_text, new_text }, …]',
        ),
        items: { type: 'array', items: { type: 'object' }, description: '一次改多个资源：[{ ref, edits: [{ field, old_text, new_text }] }, …]' },
      },
      [],
      (args) => workspace.editAll(editGroups(args)),
      (args) => {
        const refs = [...new Set(editGroups(args).map((group) => group.ref))];
        return refs.length > 1 ? describeBatch(refs.map(kindOf)) : { summary: `${refs[0]} ${args.field ?? ''}`.trim(), target: kindOf(refs[0]) };
      },
    ),
    defineTool(
      'set_state',
      '设置角色卡或玩家卡的现状初始值（用户自建状态字段）。档案字段（性别、出身、穿着、核心性格等）用 create/update 的 profile 写，不走这里。values 的键写字段标签或 key，值写原生值，null 表示清空；一次设多张卡写 items。',
      {
        ref: { type: 'string', description: 'character:<id>，或 persona（当前激活玩家卡）/ persona:<id>' },
        values: { type: 'object' },
        items: ITEMS_SCHEMA({ ref: { type: 'string' }, values: { type: 'object' } }, ['ref', 'values'], '一次设多张卡：[{ ref, values }, …]'),
      },
      [],
      (args) => {
        const items = parsed(args.items);
        if (items !== undefined) return workspace.setStateMany(items.map((item) => ({ ...item, values: parsed(item?.values) })));
        return workspace.setState(args.ref, parsed(args.values));
      },
      ({ ref, items }) => (items !== undefined
        ? describeBatch(parsed(items).map((item) => kindOf(item.ref)))
        : { summary: ref, target: kindOf(ref) }),
    ),
    defineTool(
      'delete',
      '删除资源。删一个写 ref；一次删多个写 refs（最多 50 个，有一个不存在就整批不删）。删除世界、角色卡、玩家卡，或一次删多个之前，必须先得到用户明确同意。每个世界至少保留一张玩家卡。',
      {
        ref: { type: 'string' },
        refs: { type: 'array', items: { type: 'string' }, description: '一次删多个：["entry:…", "field:persona.…"]' },
      },
      [],
      (args) => {
        const refs = parsed(args.refs);
        return refs !== undefined ? workspace.removeMany(refs) : workspace.remove(args.ref);
      },
      ({ ref, refs }) => (refs !== undefined
        ? describeBatch(parsed(refs).map(kindOf))
        : { summary: ref, target: kindOf(ref) }),
    ),
    defineTool(
      'find',
      '搜索关键词：当前世界的世界简介、条目、字段、骰子、角色卡、玩家卡，以及 CSS 片段、正则规则、参考文档。每条结果列出命中的字段名，可据此直接 edit。',
      {
        query: { type: 'string' },
        kinds: { type: 'array', items: { type: 'string', enum: FIND_KINDS }, description: '只搜这些类型' },
        world: { type: 'string', description: '搜哪个世界：世界 id，或 "all" 搜全部世界；省略为当前世界' },
        limit: { type: 'integer', description: '每页条数，默认 30，最多 100' },
        offset: { type: 'integer', description: '从第几条开始，用于翻页' },
      },
      ['query'],
      ({ query, kinds, world, limit, offset }) => workspace.find(query, { kinds: parsed(kinds), world, limit: Number(limit) || undefined, offset: Number(offset) || 0 }),
      ({ query }) => ({ summary: query }),
    ),
    ...buildWebTools(defineTool, parsed, { session: workspace.session, signal }),
  ];
}

export function buildWrappedTools(workspace, emitFn, opts = {}) {
  return buildTools(workspace, opts).map((tool) => wrapToolEvents(tool, emitFn, opts));
}
