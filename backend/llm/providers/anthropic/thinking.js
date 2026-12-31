import { providerFamily } from '../../../../shared/providers.mjs';
import { normalizeThinkingLevel } from '../../../../shared/thinking-levels.mjs';
import { resolveThinkingBudget, resolveThinkingEffort } from '../_shared/thinking-budget.js';

/**
 * 走 Anthropic 适配器的各 provider 的思考字段（只接受 shared/thinking-levels.mjs 里该 provider 列出的档位）：
 * - anthropic：强度档用 thinking.type=adaptive + output_config.effort（4.6 及以上；4.7 起不再接受 budget_tokens），
 *   预算档用 thinking.budget_tokens（4.5 及更早）
 * - MiniMax Coding Plan：thinking.type adaptive / disabled，不认 budget_tokens；强度档另加 output_config.effort（M4、M3.1 Flash、DeepSeek-Flash）
 * - kimi-coding（K3 / K2.8 Preview）：强度档用 output_config.effort low/high/max（与 Claude Code 接入 Kimi 时一致），
 *   关闭用 thinking.type=disabled
 */
export function resolveThinkingFields(config, { tools = false } = {}) {
  const { provider } = config;
  const family = providerFamily(provider);
  if (tools && family !== 'minimax-coding') return {};
  const level = normalizeThinkingLevel(provider, config.thinking_level, config.model);
  if (!level) return {};
  const effort = resolveThinkingEffort(level);
  if (level === 'thinking_disabled') return { thinking: { type: 'disabled' } };
  if (family === 'kimi-coding') return { output_config: { effort } };
  if (family === 'minimax-coding') return { thinking: { type: 'adaptive' }, ...(effort && { output_config: { effort } }) };
  if (effort) return { thinking: { type: 'adaptive' }, output_config: { effort } };
  return { thinking: { type: 'enabled', budget_tokens: resolveThinkingBudget(level) } };
}
