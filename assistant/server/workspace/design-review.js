// 按模型自己写的总案把关：招牌机制有没有真的做出来，旧账在各张卡片里有没有走样，文字里有没有生造的字。

import { openingNotes } from './opening-check.js';

const asText = (value) => (Array.isArray(value) ? value.join('、') : String(value ?? ''));
const flatRow = (row) => (row && typeof row === 'object' ? Object.values(row).flat().join('｜') : String(row ?? '')).trim();

// 从「期限（世界层）和 世界.破绽」这类写法里认出字段；剩下的短词是没建出来的
function signatureFields(design, fields) {
  let rest = asText(design?.招牌状态);
  const found = [];
  for (const field of [...fields].sort((a, b) => b.label.length - a.label.length)) {
    if (!rest.includes(field.label)) continue;
    found.push(field);
    rest = rest.replaceAll(field.label, '\u0000');
  }
  const missing = rest.replace(/[（(][^（()）]*[)）]/g, '').split(/[、;；/\n]/)
    .map((part) => part.trim().replace(/^(世界|玩家|角色)\./, ''))
    .filter((part) => /^[\u3400-\u9fff]{2,8}$/.test(part));
  return { found, missing };
}

function ledgerOf(design) {
  const { 旧账: ledger } = design ?? {};
  const rows = typeof ledger === 'string' ? ledger.split('\n') : [ledger ?? []].flat();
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

// 招牌状态要同时被骰子推动、被条目盯着，数值型的还要在尽头有人收场
function signatureProblems(design, { fields, dice, conditions }) {
  const { found, missing } = signatureFields(design, fields);
  const unbuilt = missing.map((label) => `总案的招牌状态「${label}」没有建成字段 → 建出来；不需要就用 create 只传 design 改掉「招牌状态」`);
  return [...unbuilt, ...found.flatMap((field) => {
    const { label } = field;
    const watching = conditions.filter((c) => c.target_field === field.name);
    const atEnd = watching.some((c) => {
      const span = field.max - field.min;
      const value = Number(c.value);
      return (/^>|^=$/.test(c.operator) && value >= field.max - span * 0.1) || (/^<|^=$/.test(c.operator) && value <= field.min + span * 0.1);
    });
    const bounded = field.type === 'number' && field.min != null && field.max != null;
    return [
      watching.length < 2 && `招牌状态「${label}」只有 ${watching.length} 条 state 条目盯着 → 每个取值或每一级各写一条，写清此时什么能做、什么不能做`,
      !dice.some((d) => d.text.includes(label)) && `招牌状态「${label}」没有骰子推动 → 写进骰子后果`,
      bounded && watching.length > 0 && !atEnd && `招牌状态「${label}」走到尽头（${field.min} 或 ${field.max}）时没有条目收场 → 加一条写结局`,
    ].filter(Boolean);
  })];
}

export const designProblems = (design, parts) => signatureProblems(design, parts);

/** 写卡片之前，把旧账原样递回来：隔了几千字，模型容易把谁欠谁写反。 */
export function ledgerReminder(design, { characters }) {
  const rows = ledgerOf(design);
  if (rows.length === 0 || characters.length > 0) return '';
  return `写卡片时逐条照这份旧账，双方卡片的说法要对得上：\n${rows.map((row) => `- ${row}`).join('\n')}`;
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
    `${PROOF_HEADER}下面是已写入的全部正文，像编辑审别人的稿子那样逐句读，把问题收齐，用一次 edit（items 可同时改多个资源）改好，没有问题才直接回复：`,
    '- 错字、生造的词、读不通的半句话：长文里常有同音或形近的字写错，逐句找，整句改成通顺的话',
    ...(rare.length > 0 ? [`- 这几处的字很少见，多半写错了：${rare.map((r) => `「${r}」`).join('')}`] : []),
    ...ledgerOf(design).map((row) => `- 旧账「${row}」：双方卡片、条目、开场白里，谁做的、谁知道、哪年、东西在谁手里，说法一致吗`),
    '- {{user}} 自己做过、收到过的事，有没有写成“尚不知情”',
    ...openingNotes(parts),
    '- {{user}} 开局手里的钱和东西，会不会第一回合就把核心难题解决掉（如带着 60 金币去还 25 的债）',
    '- 年龄和出生日期、钱的单位、期限和开场日期前后对得上吗',
    ...(personas.length > 1 ? [`- 现在有 ${personas.length} 张玩家卡（${personas.map((p) => `persona:${p.id} ${p.name}`).join('、')}）；用户没要多张时，把内容合到一张再删掉多余的`] : []),
    '',
    ...prose.map(([ref, text]) => `[${ref}]\n${text}`),
  ].join('\n');
}
