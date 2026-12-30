// 按模型自己写的总案把关：说好的状态有没有建出来，共同事实在各处有没有走样，成品是不是用户要的味道。

import { openingNotes } from './opening-check.js';

const asText = (value) => (Array.isArray(value) ? value.join('、') : String(value ?? ''));
const flatRow = (row) => (row && typeof row === 'object' ? Object.values(row).flat().join('｜') : String(row ?? '')).trim();

// 从「期限（世界层）和 世界.破绽」这类写法里去掉认得出的字段；剩下的短词是没建出来的
function unbuiltStates(design, fields) {
  let rest = asText(design?.核心状态);
  for (const { label } of [...fields].sort((a, b) => b.label.length - a.label.length)) rest = rest.replaceAll(label, '\u0000');
  return rest.replace(/[（(][^（()）]*[)）]/g, '').split(/[、;；/\n]/)
    .map((part) => part.trim().replace(/^(世界|玩家|角色)\./, ''))
    .filter((part) => /^[\u3400-\u9fff]{2,8}$/.test(part) && !/没有|不需要|用不着|不设|无需|暂无/.test(part));
}

function factsOf(design) {
  const { 共同事实: facts } = design ?? {};
  const rows = typeof facts === 'string' ? facts.split('\n') : [facts ?? []].flat();
  return rows.map(flatRow).filter(Boolean);
}

// GB2312 收了日常用到的全部简体字。模型写错字时常落在它外面，如「攁」「卐」。
const COMMON = (() => {
  const bytes = [];
  for (let high = 0xb0; high <= 0xf7; high += 1) for (let low = 0xa1; low <= 0xfe; low += 1) bytes.push(high, low);
  return new Set(new TextDecoder('gbk').decode(Uint8Array.from(bytes)));
})();
const MANY_RARE = 25;

/** 正文里的生僻字连同前后几个字；名字里的不算。繁体写成的世界会整篇都是，直接不查。 */
function rareWords(texts, names) {
  const known = new Set(names.join(''));
  const found = new Map();
  for (const text of texts) {
    for (const match of String(text ?? '').matchAll(/[\u3400-\u9fff]/g)) {
      const [char] = match;
      if (!COMMON.has(char) && !known.has(char) && !found.has(char)) found.set(char, text.slice(Math.max(0, match.index - 4), match.index + 5).replace(/\s+/g, ' '));
    }
  }
  return found.size > MANY_RARE ? [] : [...found.values()];
}

export const designProblems = (design, { fields }) => unbuiltStates(design, fields)
  .map((label) => `总案的核心状态「${label}」没有建成字段 → 建出来；不需要就用 create 只传 design 改掉「核心状态」`);

/** 写卡片之前，把总案里的味道、局面和共同事实递回来：隔了几千字，模型容易写偏。 */
export function designReminder(design, { characters }) {
  if (characters.length > 0) return '';
  const tone = ['基调', '不要', '眼前的事', '人物'].filter((key) => asText(design?.[key]).trim()).map((key) => `- ${key}：${asText(design[key])}`);
  const rows = [...tone, ...factsOf(design).map((row) => `- ${row}`)];
  return rows.length > 0 ? `写卡片时对着这几条：\n${rows.join('\n')}` : '';
}

// 模型刚写的全部正文，带 ref 和字段名，照着就能 edit
function proseOf({ entries, dice, personas, characters }) {
  const card = (kind) => (c) => ['system_prompt', 'first_message', 'post_prompt'].filter((key) => c[key]?.trim()).map((key) => [`${kind}:${c.id} ${key}`, c[key]]);
  return [
    ...entries.map((e) => [`entry:${e.id} content`, `${e.title}｜${e.content}`]),
    ...dice.flatMap((d) => d.prompts.map(([points, prompt]) => [`dice:${d.id} bands.${points}`, prompt])),
    ...personas.flatMap(card('persona')),
    ...characters.flatMap(card('character')),
  ];
}

export const PROOF_HEADER = '回复用户前校对一次。';

/** 结构都齐了以后，把正文原样递回去校对一次：只说「凭上文通读」时，模型并不会真的重看。 */
export function finalReading(design, parts) {
  if (!design) return '';
  const { personas, characters, entries } = parts;
  const prose = proseOf(parts);
  const rare = rareWords(prose.map(([, text]) => text), [...personas, ...characters].map((c) => c.name).concat(entries.map((e) => e.title)));
  return [
    `${PROOF_HEADER}下面是已写入的全部正文，从用户的角度读一遍，把问题收齐，写错的用一次 edit（items 可同时改多个资源）改好，缺的用一次 create 补上，然后就回复用户，个别没对上的不用再追；没有问题就直接回复：`,
    ...['基调', '不要'].filter((key) => asText(design[key]).trim()).map((key) => `- ${key}：${asText(design[key])}。有没有哪一处不符合`),
    '- 错字、生造的词、读不通的半句话，整句改通顺',
    ...(rare.length > 0 ? [`- 这几处的字很少见，多半写错了：${rare.map((r) => `「${r}」`).join('')}`] : []),
    '- 同一件事、同一个人的年龄身份、各张开场白里的时间，几处说法一致吗',
    '- 用户点名的玩法，每一种都真的能玩吗：有没有对应的骰子或状态，状态高低两头各会怎样',
    '- 要让 {{user}} 去弄清楚的事，真实答案和看得出来的地方写进条目了吗',
    ...factsOf(design).map((row) => `- 共同事实「${row}」`),
    ...openingNotes(parts),
    ...(personas.length > 1 ? [`- 现在有 ${personas.length} 张玩家卡（${personas.map((p) => `persona:${p.id} ${p.name}`).join('、')}）；用户没要多张时，把内容合到一张再删掉多余的`] : []),
    '',
    ...prose.map(([ref, text]) => `[${ref}]\n${text}`),
  ].join('\n');
}
