import { enforcePromptBudget } from '../utils/prompt-budget.js';
import { countContextTokens, countTokens } from '../utils/token-counter.js';

// 资料显示顺序由组装器确定，保留顺序不改变它。不要从用户文本反解析标签。
const PRIORITY = ['diary', 'world', 'player', 'character', 'story', 'entries', 'recall'];

function withContext(messages, text) {
  if (!text) return messages;
  const out = messages.slice();
  const i = out.findLastIndex(msg => msg.role === 'user');
  if (i < 0) {
    out.splice(out[0]?.role === 'system' ? 1 : 0, 0, { role: 'user', content: text });
  } else {
    const { content } = out[i];
    out[i] = { ...out[i], content: Array.isArray(content)
      ? [{ type: 'text', text }, ...content]
      : [text, content].filter(Boolean).join('\n\n') };
  }
  return out;
}

function withoutExtras(messages, cachedContent) {
  if (messages[0]?.role !== 'system') return messages;
  const history = messages.slice(1);
  if (cachedContent) history.unshift({ ...messages[0], content: cachedContent });
  return history;
}

// 只允许换掉最老的一个完整、未受保护、纯文本轮次。不切掉附件或拆散问答。
function exchangeableTurn(messages, protectedUsers) {
  const start = messages[0]?.role === 'system' ? 1 : 0;
  if (messages[start]?.role !== 'user') return null;
  const next = messages.findIndex((m, i) => i > start && m.role === 'user');
  if (next < 0 || messages.slice(next).filter(m => m.role === 'user').length < protectedUsers) return null;
  const turn = messages.slice(start, next);
  if (!turn.some(m => m.role === 'assistant') || turn.some(m => typeof m.content !== 'string')) return null;
  return { start, next, tokens: countContextTokens(turn) };
}

function exchangeForEvidence(budget, sections, protectedUsers, fitEntries) {
  const { messages, inputTokens } = budget;
  const turn = exchangeableTurn(messages, protectedUsers);
  if (!turn) return null;
  let room = turn.tokens;
  const keep = new Map();
  for (const kind of PRIORITY) {
    const section = kind === 'entries' ? fitEntries(room) : sections.find(s => s.kind === kind);
    if (!section) continue;
    const cost = countTokens(section.text + '\n\n');
    if (cost > room) continue;
    room -= cost;
    keep.set(kind, section);
  }
  if (!keep.size) return null;
  const selected = sections.map(s => keep.get(s.kind)).filter(Boolean);
  const turnContext = selected.map(s => s.text).join('\n\n');
  const history = [...messages.slice(0, turn.start), ...messages.slice(turn.next)];
  const fitted = withContext(history, turnContext);
  const tokens = countContextTokens(fitted);
  return tokens <= inputTokens ? { messages: fitted, inputTokens: tokens, selected, turnContext } : null;
}

/** 常规路径不改字节；超窗时以原兜底的实际输入量为上限，不消耗多余窗口。 */
export function budgetTurn(messages, { sections, pastOptions, cachedContent, maxTokens, contextLimit, mode, protectedUsers, fitEntries }) {
  // 先按旧档案确定是否超窗。不能因为新档案短了几字就重新带回整套高成本资料。
  const baseline = sections.map(s => s.baseline ?? s.text).join('\n\n');
  const assemble = text => withContext(messages, [text, pastOptions].filter(Boolean).join('\n\n'));
  const full = assemble(baseline);
  const budget = enforcePromptBudget(full, {
    contextLimit, maxTokens, mode, withoutOptional: () => withoutExtras(messages, cachedContent),
  });
  if (!budget.droppedOptional) {
    if (sections.some(s => s.baseline !== undefined)) {
      const turnContext = sections.map(s => s.text).join('\n\n');
      const candidate = assemble(turnContext);
      const inputTokens = countContextTokens(candidate);
      if (inputTokens <= budget.inputTokens) return { ...budget, messages: candidate, inputTokens, turnContext, selected: sections };
    }
    return { ...budget, turnContext: baseline, selected: sections };
  }
  const replacement = exchangeForEvidence(budget, sections, protectedUsers, fitEntries);
  return { ...budget, turnContext: '', selected: [], ...replacement };
}
