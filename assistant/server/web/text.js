// 网页转正文、按问题挑段落、判断结果是否沾边。

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', hellip: '…', mdash: '—', ndash: '–', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’' };
const NOISE = new Set(['script', 'style', 'noscript', 'svg', 'nav', 'header', 'footer', 'aside', 'form', 'iframe', 'template', 'button', 'select']);
const BLOCK = new Set(['p', 'div', 'section', 'article', 'li', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr', 'table', 'br', 'blockquote', 'pre', 'dd', 'dt', 'main']);
const MIN_LINE = 12;

export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name) => {
    if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole;
    const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

export const plainText = (html) => decodeEntities(String(html ?? '').replace(/<[^<>]*>/g, '')).replace(/\s+/g, ' ').trim();

// 从头到尾只扫一遍。网页内容不可信：用回溯的正则去配对标签，一个写坏的页面就能让服务卡上几分钟。
class Scanner {
  constructor(html) {
    this.html = html;
    this.lower = html.replace(/[A-Z]+/g, (run) => run.toLowerCase());
    this.unclosed = new Set();
    this.text = '';
    this.title = '';
    this.main = null;
  }

  // 返回结束标签的位置；某种标签后面再也没有结束标签时记下来，不重复找
  closing(name, from) {
    if (this.unclosed.has(name)) return -1;
    const at = this.lower.indexOf(`</${name}`, from);
    if (at < 0) this.unclosed.add(name);
    return at;
  }

  // 正文区从第一个 article / main 开始，到同名的最后一个结束标签为止
  markMain(name, isClosing) {
    if (!isClosing) this.main ??= { name, start: this.text.length, end: null };
    else if (this.main?.name === name) this.main.end = this.text.length;
  }

  // 处理 start 处的标签，返回接着往下扫的位置
  tag(start) {
    if (this.lower.startsWith('<!--', start)) {
      const end = this.lower.indexOf('-->', start + 4);
      return end < 0 ? this.html.length : end + 3;
    }
    const isClosing = this.lower[start + 1] === '/';
    const nameStart = start + (isClosing ? 2 : 1);
    const name = /^[a-z][a-z0-9]*/.exec(this.lower.slice(nameStart, nameStart + 12))?.[0];
    if (!name && this.lower[start + 1] !== '!') {
      this.text += '<';
      return start + 1;
    }
    const end = this.html.indexOf('>', nameStart);
    if (end < 0) return this.html.length;
    if (!isClosing && (name === 'title' || NOISE.has(name))) {
      const close = this.closing(name, end);
      if (close >= 0) {
        if (name === 'title') this.title ||= this.html.slice(end + 1, close);
        const after = this.html.indexOf('>', close);
        return after < 0 ? this.html.length : after + 1;
      }
    }
    if (BLOCK.has(name)) this.text += '\n';
    if (name === 'article' || name === 'main') this.markMain(name, isClosing);
    return end + 1;
  }

  run() {
    let at = 0;
    while (at < this.html.length) {
      const next = this.html.indexOf('<', at);
      this.text += this.html.slice(at, next < 0 ? this.html.length : next).replace(/\s+/g, ' ');
      if (next < 0) break;
      at = this.tag(next);
    }
    return this;
  }
}

/** 返回 { title, body }。去掉导航、脚本等，每个段落一行；太短的行多是菜单和按钮，丢掉。 */
export function readHtml(html) {
  const { text, title, main } = new Scanner(html).run();
  const lines = (source) => source.split('\n').map((line) => decodeEntities(line).replace(/\s+/g, ' ').trim()).filter((line) => line.length >= MIN_LINE);
  const picked = main?.end ? lines(text.slice(main.start, main.end)) : [];
  return { title: plainText(title), body: (picked.join('').length > 300 ? picked : lines(text)).join('\n') };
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
