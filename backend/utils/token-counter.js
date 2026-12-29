// 保持原有中日韩文字及标点范围，避免对长篇正文逐字创建字符串并执行正则。
function isCjk(code) {
  return (code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)
    || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef);
}
/** 每个中文字符折算的 token 数 */
const CJK_TOKENS_PER_CHAR = 0.78;

/**
 * 估算文本的 token 数。
 * - 中文字符：1 字符 ≈ 0.78 token
 * - 其他字符：1 字符 ≈ 0.25 token
 */
export function countTokens(text) {
  if (!text) return 0;

  let cjkCount = 0;
  let otherCount = 0;
  // 旧调用方可能传入多模态数组，维持逐元素估算。
  if (typeof text !== 'string') {
    for (const part of text) {
      if (Array.from(String(part)).some(ch => isCjk(ch.codePointAt(0)))) cjkCount++;
      else otherCount++;
    }
    return Math.ceil(cjkCount * CJK_TOKENS_PER_CHAR + otherCount * 0.25);
  }
  for (let i = 0; i < text.length; i++) {
    const code = text.codePointAt(i);
    if (isCjk(code)) cjkCount++;
    else otherCount++;
    if (code > 0xffff) i++; // 与 for…of 一样，代理对只计一次。
  }
  return Math.ceil(cjkCount * CJK_TOKENS_PER_CHAR + otherCount * 0.25);
}

/**
 * 对 messages 数组求 token 总和。
 * 每条消息结构：{ role, content, ... }
 */
export function countMessages(messages) {
  let total = 0;
  for (const msg of messages) {
    total += countTokens(msg.content);
  }
  return total;
}

/** 每条消息的角色与分隔符折算的 token 数 */
const MESSAGE_OVERHEAD_TOKENS = 4;

function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('');
}

/**
 * 估算一次带工具的模型请求占用的 token 数：消息正文、assistant 的工具调用、工具结果与工具定义都计入。
 */
export function countContextTokens(messages, toolDefs = []) {
  let total = toolDefs.length ? countTokens(JSON.stringify(toolDefs)) : 0;
  for (const msg of messages) {
    total += MESSAGE_OVERHEAD_TOKENS + countTokens(contentText(msg.content));
    if (msg.tool_calls?.length) total += countTokens(JSON.stringify(msg.tool_calls));
  }
  return total;
}
