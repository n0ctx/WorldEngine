/** 骰子配置的校验与归一：接口写入和世界卡导入共用同一套规则。 */

export const MIN_FACES = 2;
// crypto.randomInt 单次取值范围的上限（2^48 - 1）
export const MAX_FACES = 281_474_976_710_655;
const MAX_NAME_LENGTH = 200;
const MAX_PROMPT_LENGTH = 100_000;
const TRIGGER_MODES = ['auto', 'manual'];
const FACE_SOURCES = ['fixed', 'persona_state'];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function isFaceNumber(value, min) {
  return Number.isSafeInteger(value) && value >= min && value <= MAX_FACES;
}

/** 区间按起点排序；允许空档（掷到就不注入），不允许重叠。max 为 null 表示「以上」。 */
function normalizeBands(bands) {
  assert(Array.isArray(bands), '点数区间必须是数组');
  const normalized = bands.map((band) => {
    assert(band && typeof band === 'object', '点数区间格式不正确');
    const { min, max = null, prompt = '' } = band;
    assert(isFaceNumber(min, 1), '区间起点必须是大于 0 的整数');
    assert(max === null || (isFaceNumber(max, 1) && max >= min), '区间终点必须是整数，且不能小于起点');
    assert(typeof prompt === 'string' && prompt.length <= MAX_PROMPT_LENGTH, '提示词必须是文本，且不能过长');
    return { min, max, prompt };
  }).sort((a, b) => a.min - b.min);
  for (let i = 1; i < normalized.length; i++) {
    const previous = normalized[i - 1];
    assert(previous.max !== null && previous.max < normalized[i].min, `点数区间重叠：${normalized[i].min}`);
  }
  return normalized;
}

/** 不处理 field_id：绑定是否有效取决于所在世界，由调用方确认 */
export function normalizeDie(input) {
  const { trigger_mode = 'manual', face_source = 'fixed', faces = 20, enabled = 1, bands = [] } = input;
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  assert(name, '骰子名称不能为空');
  assert(name.length <= MAX_NAME_LENGTH, '骰子名称过长');
  assert(TRIGGER_MODES.includes(trigger_mode), '触发方式不正确');
  assert(FACE_SOURCES.includes(face_source), '面数来源不正确');
  assert(isFaceNumber(faces, MIN_FACES), `面数必须是 ${MIN_FACES} 到 ${MAX_FACES} 之间的整数`);
  assert([0, 1, true, false].includes(enabled), '启用状态不正确');
  return { name, trigger_mode, face_source, faces, enabled: enabled ? 1 : 0, bands: normalizeBands(bands) };
}
