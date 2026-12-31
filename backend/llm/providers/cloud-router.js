/**
 * 云端 LLM Provider 适配 — 路由层
 *
 * 将 streamChat / complete / completeWithTools
 * 路由到各 provider 实现模块：
 *   openai-compatible/  OpenAI / OpenRouter / GLM / Kimi / MiniMax / DeepSeek / Grok / SiliconFlow
 *   anthropic/          Anthropic Messages API
 *   gemini/             Gemini generateContent API
 */

import { getProvider } from '../../../shared/providers.mjs';
import { apiError } from './_shared/fetch-utils.js';
import {
  streamOpenAICompatible,
  completeOpenAICompatible,
  completeOpenAICompatibleWithTools,
} from './openai-compatible/index.js';
import {
  streamAnthropic,
  completeAnthropic,
  completeAnthropicWithTools,
} from './anthropic/index.js';
import {
  streamGemini,
  completeGemini,
  completeGeminiWithTools,
} from './gemini/index.js';

const ADAPTERS = {
  'openai-compatible': {
    stream: streamOpenAICompatible,
    complete: completeOpenAICompatible,
    completeWithTools: completeOpenAICompatibleWithTools,
  },
  anthropic: {
    stream: streamAnthropic,
    complete: completeAnthropic,
    completeWithTools: completeAnthropicWithTools,
  },
  gemini: {
    stream: streamGemini,
    complete: completeGemini,
    completeWithTools: completeGeminiWithTools,
  },
};

function getAdapter(provider) {
  return ADAPTERS[getProvider(provider)?.adapter] ?? null;
}

export function isCloudProvider(provider) {
  return getAdapter(provider) !== null;
}

export async function* streamChat(messages, config) {
  const adapter = getAdapter(config.provider);
  if (!adapter) throw apiError(`不支持的 provider: ${config.provider}`, 400);
  yield* adapter.stream(messages, config);
}

export async function complete(messages, config) {
  const adapter = getAdapter(config.provider);
  if (!adapter) throw apiError(`不支持的 provider: ${config.provider}`, 400);
  return adapter.complete(messages, config);
}

export async function completeWithTools(messages, toolDefs, toolHandlers, config) {
  const adapter = getAdapter(config.provider);
  if (!adapter) throw apiError(`不支持的 provider: ${config.provider}`, 400);
  return adapter.completeWithTools(messages, toolDefs, toolHandlers, config);
}
