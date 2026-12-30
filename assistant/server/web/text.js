// 网页转正文、按问题挑段落、判断结果是否沾边。

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', hellip: '…', mdash: '—', ndash: '–', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’' };
const NOISE = /<(script|style|noscript|svg|nav|header|footer|aside|form|iframe|template|button|select)\b[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/gi;
const BLOCK = /<\/?(p|div|section|article|li|ul|ol|h[1-6]|tr|table|br|blockquote|pre|dd|dt|main)\b[^>]*>/gi;
const MIN_LINE = 12;

export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name) => {
    if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole;
    const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

export const plainText = (html) => decodeEntities(String(html ?? '').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();

export function titleOf(html) {
  return plainText(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]);
}

/** 去掉导航、脚本等，每个段落一行；太短的行多是菜单和按钮，丢掉。 */
export function articleText(html) {
  const clean = html.replace(NOISE, ' ');
  const main = /<(article|main)\b[^>]*>([\s\S]*)<\/\1>/i.exec(clean)?.[2];
  const lines = (source) => source.replace(/\s+/g, ' ').replace(BLOCK, '\n').split('\n').map(plainText).filter((line) => line.length >= MIN_LINE);
  const picked = main ? lines(main) : [];
  return (picked.join('').length > 300 ? picked : lines(clean)).join('\n');
}

// 中文按相邻两字、西文按单词，够用来比较沾不沾边，不必引入分词
function termsOf(text) {
  const lower = String(text).toLowerCase();
  const words = lower.match(/[a-z0-9]{3,}/g) ?? [];
  const pairs = (lower.match(/[\u3400-\u9fff]+/g) ?? []).flatMap((run) => (
    run.length < 2 ? [] : Array.from({ length: run.length - 1 }, (_, i) => run.slice(i, i + 2))
  ));
  return new Set([...words, ...pairs]);
}

const overlap = (terms, text) => {
  const lower = text.toLowerCase();
  let hits = 0;
  for (const term of terms) if (lower.includes(term)) hits += 1;
  return hits;
};

/** 至少命中一小部分词才算沾边；没有可比的词（如纯日文假名）时不拦。 */
export function isRelevant(query, text) {
  const terms = termsOf(query);
  return terms.size === 0 || overlap(terms, text) >= Math.max(1, Math.ceil(terms.size * 0.2));
}

/** 从正文里挑和 focus 最相关的段落，按原文顺序拼到 limit 字以内；没给 focus 就取开头。 */
export function pickPassages(text, focus, limit) {
  if (text.length <= limit) return text;
  const lines = text.split('\n').flatMap((line) => line.match(/[\s\S]{1,600}/g) ?? []);
  const terms = termsOf(focus ?? '');
  const ranked = lines.map((line, index) => ({ line, index, score: overlap(terms, line) }));
  if (terms.size > 0) ranked.sort((a, b) => b.score - a.score || a.index - b.index);
  const chosen = [];
  let used = 0;
  for (const row of ranked) {
    if (used + row.line.length > limit) continue;
    used += row.line.length;
    chosen.push(row);
  }
  return chosen.sort((a, b) => a.index - b.index).map((row) => row.line).join('\n');
}
