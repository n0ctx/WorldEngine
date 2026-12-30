// 工具参数写成 JSON 文本时的解析。模型把中文写成 \uXXXX 时偶尔写坏一个字，为此整段重写代价太大：去掉坏的转义再解析。

const BROKEN_ESCAPE = /(\\\\)|\\u(?![0-9a-fA-F]{4})[0-9a-zA-Z]{0,4}/g;

function dropBrokenEscapes(text) {
  let dropped = 0;
  const fixed = text.replace(BROKEN_ESCAPE, (match, escapedSlash) => {
    if (escapedSlash) return match;
    dropped += 1;
    return '';
  });
  return dropped > 0 ? { fixed, dropped } : null;
}

/** 返回 { value, note }：解析不了时 value 是原文本，交给下游报错。 */
export function parseJsonArg(value) {
  if (typeof value !== 'string') return { value };
  try {
    return { value: JSON.parse(value) };
  } catch (err) {
    const repaired = dropBrokenEscapes(value);
    if (repaired) {
      try {
        return { value: JSON.parse(repaired.fixed), note: `有 ${repaired.dropped} 个字的转义写坏了，已略去` };
      } catch { /* 还有别的问题，按原文报错 */ }
    }
    return /^\s*[[{]/.test(value) ? { value, error: `参数不是合法 JSON（${err.message}）；直接传数组或对象，不要写成文本` } : { value };
  }
}
