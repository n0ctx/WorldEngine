// 工具参数写成 JSON 文本时的解析。为一处小错重写整段正文代价太大，两种错可以放心修：
// 中文写成 \uXXXX 时写坏了一个字（略去这个字），完整的 JSON 后面多写了收尾括号（去掉多余的）。

const BROKEN_ESCAPE = /(\\\\)|\\u(?![0-9a-fA-F]{4})[0-9a-zA-Z]{0,4}/g;

function parseDroppingTail(text) {
  try {
    return JSON.parse(text);
  } catch (err) {
    const end = Number(/after JSON at position (\d+)/.exec(err.message)?.[1]);
    if (!end || !/^[\]}\s]+$/.test(text.slice(end))) throw err;
    return JSON.parse(text.slice(0, end));
  }
}

/** 返回 { value, note }：看着像 JSON 却解析不了时返回 { error }，普通文本原样返回。 */
export function parseJsonArg(value) {
  if (typeof value !== 'string') return { value };
  let dropped = 0;
  const text = value.replace(BROKEN_ESCAPE, (match, escapedSlash) => {
    if (escapedSlash) return match;
    dropped += 1;
    return '';
  });
  try {
    return { value: parseDroppingTail(text), ...(dropped > 0 && { note: `有 ${dropped} 个字的转义写坏了，已略去` }) };
  } catch (err) {
    return /^\s*[[{]/.test(value) ? { error: `参数不是合法 JSON（${err.message}）；直接传数组或对象，不要写成文本` } : { value };
  }
}
