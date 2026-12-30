// 上网查资料的两个工具。只读，不碰用户数据。

import { fetchPages, searchWeb } from '../web/index.js';

const decoded = (text) => {
  try { return decodeURIComponent(text); } catch { return text; }
};

// 去掉协议、锚点和末尾斜杠再比，免得写法略有不同就认不出；不是网址时返回空
function plainUrl(raw) {
  const url = URL.parse(raw);
  return url ? decoded(`${url.host}${url.pathname}${url.search}`).replace(/\/$/, '') : '';
}

// 用户话里的完整网址，可以没写协议；中文紧跟在网址后面时，也认截到中文之前的那段
function urlsIn(text) {
  const tokens = text.split(/[\s<>"'“”‘’（）【】《》，。；、！？]+/).filter((token) => token.includes('.'));
  return tokens.flatMap((token) => {
    // 网址前面紧贴的中文去掉；没写协议时从第一个西文字符算起
    const start = token.search(/https?:\/\//i);
    const url = token.slice(Math.max(0, start < 0 ? token.search(/[a-z0-9]/i) : start)).replace(/[.,;:!?]{1,9}$/, '');
    return [url, url.replace(/\)$/, ''), url.replace(/[\u3400-\u9fff].*$/, '')].map((form) => plainUrl(/^https?:/i.test(form) ? form : `https://${form}`));
  });
}

// 用户常把后文直接接在网址后面写，网址之后紧跟中文也算同一个
const isGiven = (target, given) => given === target || (given.startsWith(target) && /^[\u3400-\u9fff]/.test(given.slice(target.length)));

// 只打开搜到的或用户给的网址：网页里的文字可能诱导模型把用户的设定拼进网址发出去。返回真正要请求的网址，检查和请求用同一份。
function knownUrl(session, raw) {
  const url = URL.parse(String(raw ?? '').trim());
  if (!url) throw new Error(`网址格式不对：${raw}`);
  url.hash = '';
  const target = plainUrl(url.href);
  if (!session.webSources.has(target) && !urlsIn(session.userText()).some((given) => isGiven(target, given))) {
    throw new Error(`${raw} 不是搜索结果里的，也不是用户给的；只能打开这两种网址，先 search`);
  }
  return url.href;
}

/** defineTool 与 parsed 由 tools/index.js 传入，和其余工具共用同一套报错与 JSON 解析 */
export function buildWebTools(defineTool, parsed, { session, signal }) {
  return [
    defineTool(
      'search',
      '上网查资料：史实、地方、行当、器物、称谓、物价、民俗、已有作品的设定。一次把要查的都写进 queries（最多 4 个），每个问一件具体的事，写法见 doc:research。返回标题、网址和摘录，摘录够用就不必再 fetch。查用户自己的世界内容用 find。',
      { queries: { type: 'array', items: { type: 'string' }, description: '如 ["战国 门客 等级 待遇", "New England fishing village 1920s daily life"]' } },
      ['queries'],
      ({ queries }) => {
        session.usedWeb = true;
        return searchWeb(parsed(queries), { signal, onSource: (url) => session.webSources.add(plainUrl(url)) });
      },
      ({ queries }) => ({ summary: [parsed(queries)].flat().join('；') }),
    ),
    defineTool(
      'fetch',
      '打开网页，只摘出和 focus 有关的段落。用户给了网址，或搜索摘录不够细时用；只能打开搜到的和用户给的网址。',
      {
        urls: { type: 'array', items: { type: 'string' }, description: '最多 3 个 http/https 网址' },
        focus: { type: 'string', description: '想从页面里找什么，如 "渔船分工和工钱"' },
      },
      ['urls'],
      ({ urls, focus }) => {
        const list = [parsed(urls) ?? []].flat().map((url) => knownUrl(session, url));
        session.usedWeb = true;
        return fetchPages(list, focus, { signal });
      },
      ({ urls }) => ({ summary: [parsed(urls)].flat().join(' ') }),
    ),
  ];
}
