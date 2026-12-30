// 局部替换：把资源某个文本字段里的一段原文换成新文本，一次调用可对同一资源做多处替换。

import { PartialBatchError } from './batch.js';
import { fail } from './common.js';
import { parseRef } from './refs.js';
import { editableFieldName, readEditableText } from './editable-text.js';
import { updateWorkspaceResources } from './write.js';
import { replaceText } from './text-match.js';
import { MAX_EDITS } from './limits.js';

function setPath(target, dotted, value) {
  const keys = dotted.split('.');
  let node = target;
  for (const key of keys.slice(0, -1)) node = (node[key] ??= {});
  node[keys.at(-1)] = value;
  return target;
}

function openField(ref, session, field) {
  const original = readEditableText(ref, session, field);
  return { crlf: original.includes('\r\n'), text: original.replace(/\r\n/g, '\n') };
}

function normalizeEdit(raw, kind, index, total) {
  const where = total > 1 ? `第 ${index + 1} 处：` : '';
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(`${where}每处替换需要 { field, old_text, new_text }`);
  if (typeof raw.field !== 'string' || !raw.field.trim()) fail(`${where}缺少 field（要修改的文本字段名，如 content / system_prompt）`);
  if (typeof raw.old_text !== 'string' || !raw.old_text) fail(`${where}old_text 不能为空`);
  return {
    where,
    field: editableFieldName(kind, raw.field),
    oldText: raw.old_text.replace(/\r\n/g, '\n'),
    newText: String(raw.new_text ?? '').replace(/\r\n/g, '\n'),
    replaceAll: raw.replace_all === true || raw.replace_all === 'true',
  };
}

function applyEdit(text, edit, refText) {
  const result = replaceText(text, edit.oldText, edit.newText, edit.replaceAll);
  if (result.count === 0) {
    fail(`${edit.where}${edit.field} 中找不到 old_text${result.hint ? `：${result.hint}` : ''}；先 read("${refText}") 核对原文`);
  }
  if (result.text === undefined) {
    fail(`${edit.where}old_text 在 ${edit.field} 中出现 ${result.count} 次；多带一些上下文使其唯一，或加 replace_all: true 全部替换`);
  }
  return result;
}

// 同一资源的多处替换按顺序套用，返回 { data, notes, replaced, failures }；还不写库。
// 各处替换多是互不相干的错字，一处对不上不连累其余的。
function planEdits(session, ref, edits) {
  // 换行统一成 LF 再匹配；原文用 CRLF 的字段写回时恢复，保持原有风格。
  const fields = new Map();
  const plan = { data: {}, notes: [], failures: [], replaced: 0 };
  edits.forEach((raw, index) => {
    try {
      const edit = normalizeEdit(raw, ref.kind, index, edits.length);
      const state = fields.get(edit.field) ?? openField(ref, session, edit.field);
      const result = applyEdit(state.text, edit, ref.text);
      fields.set(edit.field, { ...state, text: result.text });
      plan.replaced += result.count;
      if (result.note) plan.notes.push(`${edit.where || `${edit.field}：`}${result.note}才匹配上`);
    } catch (err) {
      plan.failures.push(err.message);
    }
  });
  for (const [field, state] of fields) setPath(plan.data, field, state.crlf ? state.text.replace(/\n/g, '\r\n') : state.text);
  return plan;
}

function editableRef(rawRef) {
  const ref = parseRef(rawRef);
  if (ref.list || ref.kind === 'doc') fail('edit 需要可修改的单个资源 ref');
  return ref;
}

function assertGroups(groups) {
  if (groups.length === 0 || groups.some(({ edits }) => !Array.isArray(edits) || edits.length === 0)) fail('edits 必须是非空数组');
  const total = groups.reduce((sum, { edits }) => sum + edits.length, 0);
  if (total > MAX_EDITS) fail(`一次最多 ${MAX_EDITS} 处替换，收到 ${total} 处；请拆成多次调用（未写入任何内容）`);
}

/**
 * groups: [{ ref, edits: [{ field, old_text, new_text, replace_all? }] }]。对得上的写入，对不上的逐处退回。
 * 一个资源写完再读下一个：同一张卡可能用 persona 和 persona:<id> 两种写法各出现一次，后面的要接着前面的结果改。
 */
export async function editWorkspaceResources(session, groups) {
  assertGroups(groups);
  const done = [];
  const failures = [];
  for (const { ref: rawRef, edits } of groups) {
    const name = groups.length > 1 ? `${rawRef} ` : '';
    try {
      const plan = planEdits(session, editableRef(rawRef), edits);
      failures.push(...plan.failures.map((row) => `${name}${row}`));
      if (plan.replaced === 0) continue;
      const receipt = await updateWorkspaceResources(session, [{ ref: rawRef, data: plan.data }]);
      const detail = [plan.replaced > 1 ? `替换 ${plan.replaced} 处` : null, ...plan.notes].filter(Boolean).join('；');
      done.push(detail ? `${receipt}（${detail}）` : receipt);
    } catch (err) {
      failures.push(`${name}${err.message}`);
    }
  }
  if (done.length === 0) fail(failures.join('；'));
  if (failures.length === 0) return done.join('；');
  throw new PartialBatchError(`${done.join('；')}。还有 ${failures.length} 处没改成，其余已写入，不要重发：${failures.join('；')}`);
}
