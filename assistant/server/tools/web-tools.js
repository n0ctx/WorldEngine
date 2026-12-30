// 上网查资料的两个工具。只读，不碰用户数据。

import { fetchPages, searchWeb } from '../web/index.js';

/** defineTool 与 parsed 由 tools/index.js 传入，和其余工具共用同一套报错与 JSON 解析 */
export function buildWebTools(defineTool, parsed) {
  return [
    defineTool(
      'search',
      '上网查资料：史实、地方、行当、器物、称谓、物价、民俗、已有作品的设定。一次把要查的都写进 queries（最多 4 个），每个问一件具体的事，写法见 doc:research。返回标题、网址和摘录，摘录够用就不必再 fetch。查用户自己的世界内容用 find。',
      { queries: { type: 'array', items: { type: 'string' }, description: '如 ["战国 门客 等级 待遇", "New England fishing village 1920s daily life"]' } },
      ['queries'],
      ({ queries }) => searchWeb(parsed(queries)),
      ({ queries }) => ({ summary: [parsed(queries)].flat().join('；') }),
    ),
    defineTool(
      'fetch',
      '打开网页，只摘出和 focus 有关的段落。用户给了网址，或搜索摘录不够细时用。',
      {
        urls: { type: 'array', items: { type: 'string' }, description: '最多 3 个 http/https 网址' },
        focus: { type: 'string', description: '想从页面里找什么，如 "渔船分工和工钱"' },
      },
      ['urls'],
      ({ urls, focus }) => fetchPages(parsed(urls), focus),
      ({ urls }) => ({ summary: [parsed(urls)].flat().join(' ') }),
    ),
  ];
}
