// OpenAI-compatible 系列 provider 的 thinking 字段写入逻辑。
import {
  THINKING_BUDGET_LOW,
  THINKING_BUDGET_MEDIUM,
  THINKING_BUDGET_HIGH,
} from '../../../utils/constants.js';
import { providerFamily } from '../../../../shared/providers.mjs';
import { normalizeThinkingLevel, usesQwen4RpThinking } from '../../../../shared/thinking-levels.mjs';
import { resolveThinkingEffort } from '../_shared/thinking-budget.js';

/** qwen-style thinking_budget（enable_thinking + thinking_budget 数值） */
const QWEN_BUDGETS = {
  qwen_low:    THINKING_BUDGET_LOW,
  qwen_medium: THINKING_BUDGET_MEDIUM,
  qwen_high:   THINKING_BUDGET_HIGH,
};

// llama.cpp 的 Qwen3 模板只认 low|medium|xhigh，「高」映射到服务端最高档 xhigh
const LLAMACPP_EFFORTS = { effort_low: 'low', effort_medium: 'medium', effort_high: 'xhigh' };

/**
 * 按 applyThinkingToOpenAICompatibleBody 的返回值判断请求体能否带 temperature 等采样参数。
 * - kimi：各模型都把 temperature 固定（K3 为 1.0，K2.6 思考 1.0 / 非思考 0.6），传其他值即 400
 * - openai：推理模型思考开启时不支持 temperature、top_p 与惩罚参数
 * 其余 provider 思考时照常接受（或自行忽略），保留用户设置。
 */
export function acceptsSamplingParams(config, thinkingState) {
  if (config?.provider === 'kimi') return false;
  return thinkingState !== 'enabled' || config?.provider !== 'openai';
}

/**
 * 把 thinking_level 翻译成对应 provider 的请求体字段，并写入 body。
 * 只接受 shared/thinking-levels.mjs 里该 provider 列出的档位，其余一律不下发。
 *
 * 各 provider 实际语法（2026-10 官方文档）：
 * - openai：reasoning_effort: none（关闭）/ low / medium / high / xhigh / max
 * - grok：reasoning_effort: none（关闭，仅 grok-4.3）/ low / medium / high / xhigh
 * - openrouter：reasoning: { effort } 或 reasoning: { enabled }
 * - xiaomi / xiaomi-coding（含 -sgp、-ams）：thinking: { type: enabled | disabled }
 * - minimax：thinking: { type: adaptive | disabled }（disabled 仅 M3、DeepSeek-Flash 生效，M2.x 忽略，M4 与 M3.1 Flash 报错，已改为低档）；强度档另加 reasoning_effort（M4、M3.1 Flash、DeepSeek-Flash）
 * - deepseek / glm / glm-coding：thinking: { type }，强度档另加 reasoning_effort（GLM 仅 5.2 及以上）
 * - kimi：关闭发 thinking: { type: disabled }（K2.6）；强度档发 reasoning_effort（K3）
 * - qwen / siliconflow：enable_thinking + thinking_budget；强度档另加 reasoning_effort（Qwen3.8；硅基流动仅 DeepSeek-V4、GLM-5.2）
 * - llamacpp：关闭用 chat_template_kwargs.enable_thinking=false；强度档用 reasoning_effort（按请求覆盖 server 默认值）
 *
 * 返回值：'enabled'（思考开启）| 'disabled'（显式关闭）| null（未应用任何字段：自动 / 不支持）
 */
export function applyThinkingToOpenAICompatibleBody(body, config) {
  const provider = config?.provider;
  const lvl = normalizeThinkingLevel(provider, config?.thinking_level, config?.model);
  if (!lvl) return null;

  const disabled = lvl === 'thinking_disabled';
  const state = disabled ? 'disabled' : 'enabled';
  const effort = resolveThinkingEffort(lvl);

  switch (providerFamily(provider)) {
    case 'openai':
      body.reasoning_effort = disabled ? 'none' : effort;
      return state;
    case 'grok':
      body.reasoning_effort = disabled ? 'none' : effort;
      return state;
    case 'openrouter':
      body.reasoning = effort ? { effort } : { enabled: !disabled };
      return state;
    case 'xiaomi':
    case 'xiaomi-coding':
      body.thinking = { type: state };
      return state;
    case 'minimax':
      body.thinking = { type: disabled ? 'disabled' : 'adaptive' };
      if (effort) body.reasoning_effort = effort;
      return state;
    case 'deepseek':
    case 'glm':
    case 'glm-coding':
      body.thinking = { type: state };
      if (effort) body.reasoning_effort = effort;
      return state;
    case 'kimi':
      if (disabled) body.thinking = { type: 'disabled' };
      else body.reasoning_effort = effort;
      return state;
    case 'qwen':
    case 'siliconflow':
      body.enable_thinking = !disabled;
      if (QWEN_BUDGETS[lvl]) body.thinking_budget = QWEN_BUDGETS[lvl];
      if (effort) body.reasoning_effort = effort;
      return state;
    case 'llamacpp':
      // 模板开关可显式关闭；Qwen4 RP 的顶层 reasoning_effort=off 反而会落到 high。
      if (disabled) body.chat_template_kwargs = { ...(body.chat_template_kwargs || {}), enable_thinking: false };
      else body.reasoning_effort = usesQwen4RpThinking(provider, config.model) ? effort : LLAMACPP_EFFORTS[lvl];
      return state;
    default:
      return null;
  }
}
