// 新建世界的收尾检查：示例占位没换掉的地方，以及卡片漏填的项。

import { getEditableProfileFields, parseProfileDefaults } from '../../../backend/memory/state-memory-schema.js';

// 与 docs/world.md、docs/character.md 示例里的占位写法一致
const LEFTOVER = /\[填[：:][^\]]*\]/;
// docs/character.md 人设格式里每个人物都要写的项；模型写得省时常整项跳过
const MIN_PORTRAIT = 400;
const MIN_OPENING = 80;
// docs/character.md 要求的下限；短于它的多半只有标签，没有具体的事
const textLength = (text) => (text ?? '').replace(/\s/g, '').length;
const thinTexts = ({ system_prompt: portrait, first_message: opening }) => [
  portrait?.trim() && textLength(portrait) < MIN_PORTRAIT && `人设只有 ${textLength(portrait)} 字，到 ${MIN_PORTRAIT} 字以上，加具体的事和细节，不加形容词（用户要短的就不用管）`,
  opening?.trim() && textLength(opening) < MIN_OPENING && `开场白只有 ${textLength(opening)} 字，写到 120 字以上，补上他手里正在做的事和具体要求`,
].filter(Boolean);
const PORTRAIT_ITEMS = ['核心标签', '外貌特征', '气质表现', '过去经历', '外在性格', '内在性格', '性格优点', '性格缺陷', '世界观', '价值观', '方法论'];
const CARD_KINDS = [
  { list: 'personas', kind: 'persona', entityType: 'player', required: ['system_prompt'] },
  { list: 'characters', kind: 'character', entityType: 'character', required: ['system_prompt', 'post_prompt', 'first_message'] },
];

export function leftoverPlaceholders({ entries, dice, personas, characters }) {
  const texts = [
    ...entries.map((e) => [e.title, e.content]),
    ...dice.map((d) => [d.name, d.text]),
    ...[...personas, ...characters].map((c) => [c.name, [c.system_prompt, c.post_prompt, c.first_message].join('\n')]),
  ];
  const names = texts.filter(([, text]) => LEFTOVER.test(text ?? '')).map(([name]) => `「${name}」`);
  return names.length > 0 ? [`${names.join('')}里还有 [填：…] 占位 → 换成具体内容`] : [];
}

// 人设里会用全名，也会只叫名、只叫姓，或去掉头衔（克罗镇长 → 克罗）；西文名只按空格和间隔号拆
function namesOf({ name }) {
  const parts = name.split(/[·・\s]+/).filter((part) => part.length > 1);
  return [name, ...parts, ...parts.filter((part) => /^[\u3400-\u9fff]{3,}$/.test(part)).flatMap((part) => [part.slice(0, 2), part.slice(-2)])];
}

// 几个角色的数值状态全都一个样才算没拉开；生命这类有一项相同很正常，都在满值也正常
function flatAttitudes(attitudes, count) {
  const isFlat = ({ values }) => values.length === count && new Set(values).size === 1;
  return attitudes.every(isFlat) ? attitudes.filter(({ values, max }) => Number(values[0]) !== max) : [];
}

/** 角色之间、玩家和角色之间没有关系，或几个角色的初始数值都一样：各自成岛，局面转不起来。 */
export function castProblems({ personas, characters, attitudes }) {
  if (characters.length < 2) return [];
  const cast = [...personas, ...characters];
  const strangers = cast.filter((card) => !characters.some((other) => other !== card && namesOf(other).some((n) => card.system_prompt?.includes(n))));
  return [
    strangers.length > 0 && `${strangers.map((c) => `「${c.name}」`).join('')}的人设没提到任何别的角色 → 在「过去经历」里点名写出和谁有什么旧账、现在想要对方什么`,
    ...flatAttitudes(attitudes, characters.length)
      .map(({ label }) => `几个角色的「${label}」初始值都一样 → 用 set_state 按各自与 {{user}} 的过去拉开`),
  ].filter(Boolean);
}

/** 每张没填全的卡片一条，列出缺的字段，模型可以直接照着 update。 */
export function cardGaps(worldId, cards) {
  return CARD_KINDS.flatMap(({ list, kind, entityType, required }) => {
    const profileFields = getEditableProfileFields(worldId, entityType);
    return cards[list].map((card) => {
      const profile = parseProfileDefaults(card.profile_defaults_json);
      const portrait = card.system_prompt?.trim();
      const lacking = [
        ...(portrait ? PORTRAIT_ITEMS.filter((item) => !portrait.includes(item)).map((item) => `人设的「${item}」`) : []),
        ...required.filter((key) => !card[key]?.trim()),
        ...profileFields.filter((f) => !(f.key in profile)).map((f) => `profile.${f.label}`),
      ];
      const faults = [lacking.length > 0 && `没填 ${lacking.join('、')}`, ...thinTexts(card)].filter(Boolean);
      return faults.length > 0 ? `${kind}:${card.id}（${card.name}）${faults.join('；')} → update 补上` : null;
    }).filter(Boolean);
  });
}
