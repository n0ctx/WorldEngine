import { PROVIDERS } from './providers.mjs';

// 各服务商「思考强度」可选档位的单一来源：前端设置页的选项、后端的配置校验与请求体拼装都以此为准。
// 档位依据 2026-10 各家官方接口文档；档位如何写进请求体见
// backend/llm/providers/openai-compatible/thinking.js、anthropic/index.js、gemini/index.js、ollama/native.js。
// 标签括号里写的是只对部分模型有效的档位的适用范围。

export const THINKING_BUDGET_LOW = 1024;
export const THINKING_BUDGET_MEDIUM = 8192;
export const THINKING_BUDGET_HIGH = 16384;

const EFFORT_LABELS = { minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高' };

function efforts(names, note) {
  return names.map((name) => ({
    value: `effort_${name}`,
    label: note ? `${EFFORT_LABELS[name]}（${note}）` : EFFORT_LABELS[name],
  }));
}

function budgets(prefix, note) {
  return [
    ['low', '少', THINKING_BUDGET_LOW],
    ['medium', '中', THINKING_BUDGET_MEDIUM],
    ['high', '多', THINKING_BUDGET_HIGH],
  ].map(([name, label, tokens]) => ({
    value: `${prefix}_${name}`,
    label: `${label}（最多 ${tokens} Token${note ? `，${note}` : ''}）`,
  }));
}

function off(note) {
  return { value: 'thinking_disabled', label: note ? `关闭（${note}）` : '关闭' };
}

function on(note) {
  return { value: 'thinking_enabled', label: note ? `开启（${note}）` : '开启' };
}

const MINIMAX_LEVELS = [off('M3、DeepSeek'), on(), ...efforts(['low', 'medium', 'high', 'xhigh', 'max'], 'M4、M3.1 Flash、DeepSeek')];
// M4 与 M3.1 Flash 必须思考，发关闭会报 400
const MINIMAX_ALWAYS_THINKING_LEVELS = [on(), ...efforts(['low', 'medium', 'high', 'xhigh', 'max'])];
const QWEN_LEVELS = [off(), on('强度由模型决定'), ...budgets('qwen')];
const LOCAL_EFFORT_LEVELS = [off(), ...efforts(['low', 'medium', 'high'])];
const QWEN4_RP_LEVELS = [off(), ...efforts(['low', 'high', 'xhigh'])];

const FAMILY_LEVELS = {
  openai: [
    off('GPT-6 Astra、GPT-6.1 Sol 除外'),
    ...efforts(['low', 'medium', 'high']),
    ...efforts(['xhigh'], 'GPT-5.2 及以上'),
    ...efforts(['max'], 'GPT-6、GPT-5.6'),
  ],
  anthropic: [
    ...efforts(['low', 'medium', 'high'], 'Claude 4.6 及以上'),
    ...efforts(['xhigh'], 'Claude 4.7 及以上'),
    ...efforts(['max'], 'Claude 4.6 及以上'),
    ...budgets('budget', 'Claude 4.5 及更早'),
  ],
  gemini: [
    ...efforts(['minimal'], 'Flash / Flash-Lite 3.x，3.8 Flash 除外'),
    ...efforts(['low', 'medium', 'high'], 'Gemini 3 及以上'),
    ...budgets('budget', 'Gemini 2.5'),
  ],
  openrouter: [off('强制思考的模型除外'), on('强度由模型决定'), ...efforts(['low', 'medium', 'high', 'xhigh', 'max'])],
  deepseek: [off(), ...efforts(['low', 'high', 'max'])],
  grok: [off('grok-4.3'), ...efforts(['low', 'medium', 'high']), ...efforts(['xhigh'], 'grok-4.6 及以上')],
  siliconflow: [...QWEN_LEVELS, ...efforts(['high', 'max'], 'DeepSeek-V4、GLM-5.2')],
  qwen: [...QWEN_LEVELS, ...efforts(['low', 'medium', 'xhigh'], 'Qwen3.8')],
  xiaomi: [off(), on()],
  'xiaomi-coding': [off(), on()],
  glm: [off('GLM-5.2 及更早'), on(), ...efforts(['low', 'high', 'max'], 'GLM-5.2 及以上')],
  'glm-coding': [off('服务端按低档思考'), on(), ...efforts(['low', 'high', 'max'])],
  kimi: [off('K2.6'), ...efforts(['low', 'high', 'max'], 'K3')],
  'kimi-coding': [off('改由 K2.8 Preview 不思考作答'), ...efforts(['low', 'high', 'max'], 'highspeed 除外')],
  minimax: MINIMAX_LEVELS,
  'minimax-coding': MINIMAX_LEVELS,
  ollama: LOCAL_EFFORT_LEVELS,
  llamacpp: LOCAL_EFFORT_LEVELS,
};

export const PROVIDER_THINKING_LEVELS = Object.freeze(Object.fromEntries(
  PROVIDERS.filter(({ family }) => FAMILY_LEVELS[family]).map(({ id, family }) => [id, FAMILY_LEVELS[family]]),
));

export function usesQwen4RpThinking(provider, model) {
  return provider === 'llamacpp' && model === 'qwen4-35b-rp';
}

function isMiniMaxAlwaysThinking(provider, model) {
  return PROVIDER_THINKING_LEVELS[provider] === MINIMAX_LEVELS && /^MiniMax-M(4|3\.1)(-|$)/i.test(model ?? '');
}

export function getThinkingOptions(provider, model) {
  if (usesQwen4RpThinking(provider, model)) return QWEN4_RP_LEVELS;
  if (isMiniMaxAlwaysThinking(provider, model)) return MINIMAX_ALWAYS_THINKING_LEVELS;
  return PROVIDER_THINKING_LEVELS[provider] ?? [];
}

export function normalizeThinkingLevel(provider, level, model) {
  // 旧版共用 llama.cpp 的「中」。迁到最低的开启档，避免让副模型因升档而变慢。
  if (level === 'effort_medium' && usesQwen4RpThinking(provider, model)) return 'effort_low';
  // 原本要「关闭」的人想少思考；回到「自动」反而是服务端默认的最高档。
  if (level === 'thinking_disabled' && isMiniMaxAlwaysThinking(provider, model)) return 'effort_low';
  return getThinkingOptions(provider, model).some((option) => option.value === level) ? level : null;
}

export function isThinkingLevelSupported(provider, level) {
  return normalizeThinkingLevel(provider, level) !== null;
}
