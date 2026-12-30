// 按模型自己写的总案把关：招牌机制有没有真的做出来，旧账在各张卡片里有没有走样，文字里有没有生造的字。

const list = (value) => (Array.isArray(value) ? value : String(value ?? '').split(/[、,，\n]/)).map((v) => String(v).trim()).filter(Boolean);
const bare = (label) => label.replace(/^(世界|玩家|角色)\./, '');

const ledgerOf = (design) => (Array.isArray(design?.旧账) ? design.旧账 : String(design?.旧账 ?? '').split('\n'))
  .map((row) => (typeof row === 'string' ? row.trim() : JSON.stringify(row))).filter(Boolean);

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
  return list(design?.招牌状态).map(bare).flatMap((label) => {
    const field = fields.find((f) => f.label === label);
    if (!field) return [`总案的招牌状态「${label}」没有建成字段 → 建出来，或改掉总案里没用上的机制`];
    const watching = conditions.filter((c) => c.target_field === field.name);
    const atEnd = watching.some((c) => {
      const span = field.max - field.min;
      const value = Number(c.value);
      return (/^>/.test(c.operator) && value >= field.max - span * 0.1) || (/^<|^=$/.test(c.operator) && value <= field.min + span * 0.1);
    });
    const bounded = field.type === 'number' && field.min != null && field.max != null;
    return [
      watching.length < 2 && `招牌状态「${label}」只有 ${watching.length} 条 state 条目盯着 → 每个取值或每一级各写一条，写清此时什么能做、什么不能做`,
      !dice.some((d) => d.text.includes(label)) && `招牌状态「${label}」没有骰子推动 → 写进骰子后果`,
      bounded && watching.length > 0 && !atEnd && `招牌状态「${label}」走到尽头（${field.min} 或 ${field.max}）时没有条目收场 → 加一条写结局`,
    ].filter(Boolean);
  });
}

export function designProblems(design, parts) {
  const { entries, dice, personas, characters } = parts;
  const cards = [...personas, ...characters];
  const rare = rareWords(
    [...entries.map((e) => e.content), ...dice.map((d) => d.text), ...cards.flatMap((c) => [c.system_prompt, c.post_prompt, c.first_message])],
    [...cards.map((c) => c.name), ...entries.map((e) => e.title)],
  );
  return [
    ...signatureProblems(design, parts),
    personas.length > 1 && `有 ${personas.length} 张玩家卡（${personas.map((p) => `persona:${p.id} ${p.name}`).join('、')}）；用户没要多张时，把内容合到一张再删掉多余的`,
    rare.length > 0 && `可能写错了字：${rare.map((r) => `「${r}」`).join('')} → 用 edit 改正，确实是这个字就不用管`,
  ].filter(Boolean);
}

/** 写卡片之前，把旧账原样递回来：隔了几千字，模型容易把谁欠谁写反。 */
export function ledgerReminder(design, { characters }) {
  const rows = ledgerOf(design);
  if (rows.length === 0 || characters.length > 0) return '';
  return `写卡片时逐条照这份旧账，双方卡片的说法要对得上：\n${rows.map((row) => `- ${row}`).join('\n')}`;
}

/** 结构都齐了以后，请模型对照旧账通读一次。 */
export function finalReading(design) {
  const rows = ledgerOf(design);
  if (rows.length === 0) return '';
  return [
    '回复用户前通读一次你刚写的全部内容（凭上文即可，不用再 read），有问题用一次 update 或 edit 改好，没有就直接回复：',
    ...rows.map((row) => `- 旧账「${row}」：双方卡片、条目、开场白里，谁做的、谁知道、哪年、东西在谁手里，说法一致吗`),
    '- {{user}} 自己做过、收到过的事，有没有写成“尚不知情”',
    '- 年龄和出生日期、钱的单位、地点和时间前后对得上吗',
    '- 有没有读不通的句子',
  ].join('\n');
}
