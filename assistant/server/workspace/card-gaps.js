// 新建世界的收尾检查：示例占位没换掉的地方，以及卡片漏填的项。

import { getEditableProfileFields, parseProfileDefaults } from '../../../backend/memory/state-memory-schema.js';

// 与 docs/world.md、docs/character.md 示例里的占位写法一致
const LEFTOVER = /\[填[：:][^\]]*\]/;
// docs/character.md 人设格式里每个人物都要写的项；模型写得省时常整项跳过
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
      return lacking.length > 0 ? `${kind}:${card.id}（${card.name}）没填 ${lacking.join('、')} → update 补上` : null;
    }).filter(Boolean);
  });
}
