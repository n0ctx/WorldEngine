// create / update 的 data 里每种资源能写哪些字段，拼进工具说明。

import { DICE_FIELDS } from '../workspace/index.js';
import { ENTRY_FIELDS } from '../workspace/entries.js';
import { FIELD_FIELDS } from '../workspace/fields.js';
import { CHARACTER_FIELDS, PERSONA_FIELDS } from '../workspace/cards.js';
import { WORLD_FIELDS } from '../workspace/world.js';
import { CSS_FIELDS, REGEX_FIELDS } from '../workspace/style.js';

export const DATA_FIELDS_HELP = [
  `world: ${WORLD_FIELDS.join(', ')}（profile: { "时间": "YYYY-MM-DD", "地点": "开场地点" }，新会话开始时带入；建世界时时间必填）`,
  `entry: ${ENTRY_FIELDS.join(', ')}（trigger: always/keyword/llm/state；conditions: [{ field: "玩家.生命", op: "<", value: 30 }]；enabled: false 表示停用；order: 从 1 开始的位置）`,
  `field: ${FIELD_FIELDS.join(', ')}（target: world/persona/character；type: number/text/enum/list/boolean/datetime/table；default 写原生值）`,
  `character: ${CHARACTER_FIELDS.join(', ')}（profile: { 档案字段标签: 文本或文本列表 }，如 { "性别": "女", "核心性格": ["冷静"] }；state: { 状态字段标签: 原生值 }）`,
  `persona: ${PERSONA_FIELDS.join(', ')}（profile 同角色卡，没有人格组；state: { 字段标签: 原生值 }）`,
  `dice: ${DICE_FIELDS.join(', ')}（trigger: auto 每轮自动 / manual 玩家点亮；faces: 整数，或 "玩家.力量" 跟随数值状态；bands: { "1-5": "掷中时的提示词", "16+": "…" }，没写到的点数不影响故事）`,
  `css: ${CSS_FIELDS.join(', ')}`,
  `regex: ${REGEX_FIELDS.join(', ')}（scope: display_only/ai_output/user_input/prompt_only）`,
  'config: 全局设置的局部补丁，如 { "global_system_prompt": "…" }',
].join('\n');
