/**
 * model-catalog.js — 拉取各 provider 的模型列表 + LLM 连通性验证
 */

import { validateModelFetchBaseUrl } from '../utils/network-safety.js';
import { complete } from '../llm/index.js';
import { DEFAULT_BASE_URLS } from '../llm/providers/_shared/base-urls.js';
import { extractProviderError } from '../llm/providers/_shared/fetch-utils.js';
import { ANTHROPIC_API_VERSION } from '../llm/providers/anthropic/constants.js';
import { createLogger, formatMeta } from '../utils/logger.js';
import { OLLAMA_DEFAULT_BASE_URL, LMSTUDIO_DEFAULT_BASE_URL, LLAMACPP_DEFAULT_BASE_URL } from '../utils/constants.js';
import { getDynamicPricingOrEmpty, lookupPricingFromMap, getFallbackPricing, KNOWN_PRICES, toPrice1M } from './model-pricing.js';

const log = createLogger('config', 'blue');

// ============================================================
// 模型列表拉取 — 公共逻辑
// ============================================================

/**
 * OpenAI-compatible 模型列表拉取（通用）
 * 适用于：OpenAI / OpenRouter / GLM / Kimi / MiniMax / DeepSeek / Grok / SiliconFlow / LM Studio / llama.cpp
 * 返回 { id, inputPrice?, outputPrice?, contextLimit? }[]，价格单位 $/1M tokens
 * 目前只有 OpenRouter 在模型列表 API 中返回价格
 */
const OPENAI_COMPATIBLE_BASE_URLS = {
  openai: 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  glm: 'https://api.z.ai/api/paas/v4',
  'glm-coding': 'https://api.z.ai/api/coding/paas/v4',
  kimi: 'https://api.moonshot.cn/v1',
  minimax: 'https://api.minimax.cn/v1',
  deepseek: 'https://api.deepseek.com',
  grok: 'https://api.x.ai/v1',
  siliconflow: 'https://api.siliconflow.cn/v1',
  qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  lmstudio: LMSTUDIO_DEFAULT_BASE_URL,
  llamacpp: LLAMACPP_DEFAULT_BASE_URL,
};

// 本地 OpenAI 兼容服务的接口地址填到端口为止，对话与模型列表都在 /v1 下
const LOCAL_V1_PROVIDERS = new Set(['lmstudio', 'llamacpp']);

/** 填写的接口地址（留空用默认）校验后返回，供模型列表拉取 */
function resolveFetchBaseUrl(provider, baseUrl) {
  return validateModelFetchBaseUrl(provider, baseUrl || DEFAULT_BASE_URLS[provider]);
}

/** 模型列表条目里的上下文上限：正整数才带上，供 model-context-limit.js 读取 */
function withContextLimit(entry, value) {
  if (Number.isInteger(value) && value > 0) entry.contextLimit = value;
  return entry;
}

async function fetchOpenAICompatibleModels(base, apiKey, provider) {
  const url = `${base.replace(/\/+$/, '')}/models`;
  const headers = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const dynamicPrices = await getDynamicPricingOrEmpty(provider);
  const resp = await fetch(url, { headers });
  if (!resp.ok) throw new Error(`API ${resp.status}`);
  const data = await resp.json();
  const providerError = extractProviderError(data);
  if (providerError) throw new Error(providerError);
  return (data.data || []).map((m) => {
    const entry = { id: m.id };
    // OpenRouter 在模型列表中返回 pricing 字段（优先级最高）
    if (provider === 'openrouter' && m.pricing) {
      const inp = toPrice1M(m.pricing.prompt);
      const out = toPrice1M(m.pricing.completion);
      if (inp != null) entry.inputPrice = inp;
      if (out != null) entry.outputPrice = out;
    } else {
      // 其他 provider：优先用动态官方价格，失败再回退静态表
      const known = lookupPricingFromMap(dynamicPrices, m.id) || getFallbackPricing(m.id);
      if (known) Object.assign(entry, known);
    }
    return withContextLimit(entry, m.context_length);
  });
}

/**
 * Anthropic 原生协议的模型列表拉取（GET {base}/v1/models）
 * 适用于：Anthropic / MiniMax Coding Plan（/anthropic 兼容端点）
 */
async function fetchAnthropicModels(base, apiKey, provider) {
  const resp = await fetch(`${base.replace(/\/+$/, '')}/v1/models`, {
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_API_VERSION,
    },
  });
  if (!resp.ok) {
    let providerError = null;
    try {
      providerError = extractProviderError(await resp.json());
    } catch { /* not JSON */ }
    throw new Error(providerError || `API ${resp.status}`);
  }
  const data = await resp.json();
  const dynamicPrices = await getDynamicPricingOrEmpty(provider);
  return (data.data || []).map((m) => {
    const known = lookupPricingFromMap(dynamicPrices, m.id) || getFallbackPricing(m.id) || {};
    return withContextLimit({ id: m.id, ...known }, m.max_input_tokens);
  });
}

const withKnownPrices = (ids) => ids.map((id) => ({ id, ...KNOWN_PRICES.get(id) }));
const withPlanQuota = (ids) => ids.map((id) => ({ id, inputPrice: 0, outputPrice: 0 }));

const MINIMAX_CODING_MODELS = withKnownPrices([
  'MiniMax-M4',
  'MiniMax-M3.1-Flash',
  'DeepSeek-Flash',
  'MiniMax-M3',
  'MiniMax-M2.7',
  'MiniMax-M2.7-highspeed',
  'MiniMax-M2.5',
  'MiniMax-M2.5-highspeed',
  'MiniMax-M2.1',
  'MiniMax-M2.1-highspeed',
  'MiniMax-M2',
]);

// Token Plan 按套餐额度计费，没有 ultraspeed
const XIAOMI_CODING_MODELS = withPlanQuota(['mimo-v2.6-pro', 'mimo-v2.6-flash']);

/** 内置模型表：拉不到服务商的模型列表时使用 */
const STATIC_MODELS = new Map([
  ['kimi-coding', withKnownPrices(['k3', 'k3-256k', 'kimi-for-coding', 'kimi-for-coding-highspeed'])],
  ['minimax-coding', MINIMAX_CODING_MODELS],
  ['minimax-coding-intl', MINIMAX_CODING_MODELS],
  // Coding Plan 只开放这两个模型（旧名由服务端改道），按周额度计费
  ['glm-coding', withPlanQuota(['GLM-5.3', 'GLM-5.3-Flash'])],
  ['xiaomi', ['mimo-v2.6-pro', 'mimo-v2.6-pro-ultraspeed', 'mimo-v2.6-flash'].map((id) => ({ id }))],
  ['xiaomi-coding', XIAOMI_CODING_MODELS],
  ['xiaomi-coding-sgp', XIAOMI_CODING_MODELS],
  ['xiaomi-coding-ams', XIAOMI_CODING_MODELS],
]);

/**
 * 有静态表的 provider 中，有模型列表端点的动态拉取；无端点或无 Key 时返回空数组
 * kimi-coding 走 OpenAI 兼容协议（chat 地址 /coding 下的 /v1/models）；
 * minimax-coding（国内站）/ minimax-coding-intl（国际站）走 Anthropic 兼容协议（与 chat 同源的 /anthropic/v1/models）；
 * xiaomi / xiaomi-coding（国内）/ -sgp（新加坡）/ -ams（欧洲）走 OpenAI 兼容协议（与 chat 同源的 /v1/models）
 */
async function fetchListedModels(provider, apiKey, baseUrl) {
  if (!apiKey) return [];
  switch (provider) {
    case 'kimi-coding':
      return fetchOpenAICompatibleModels(`${resolveFetchBaseUrl(provider, baseUrl)}/v1`, apiKey, provider);
    case 'minimax-coding':
    case 'minimax-coding-intl':
      return fetchAnthropicModels(resolveFetchBaseUrl(provider, baseUrl), apiKey, provider);
    case 'xiaomi':
    case 'xiaomi-coding':
    case 'xiaomi-coding-sgp':
    case 'xiaomi-coding-ams':
      return fetchOpenAICompatibleModels(resolveFetchBaseUrl(provider, baseUrl), apiKey, provider);
    default:
      return [];
  }
}

export async function fetchModels(provider, apiKey, baseUrl) {
  const staticModels = STATIC_MODELS.get(provider);
  if (staticModels) {
    // 优先动态拉取真实模型名（随会员档位与新模型上线变化），失败、无 Key 或无列表端点时回退静态表
    try {
      const models = await fetchListedModels(provider, apiKey, baseUrl);
      if (models.length) return models;
    } catch (error) {
      log.warn(`models.dynamic_fetch_failed ${formatMeta({ provider, error: error.message })}`);
    }
    return staticModels;
  }

  // Anthropic — 原生 /v1/models 接口
  if (provider === 'anthropic') {
    if (!apiKey) throw new Error('Anthropic 需要 API Key 才能拉取模型列表');
    return fetchAnthropicModels(baseUrl || DEFAULT_BASE_URLS.anthropic, apiKey, provider);
  }

  // Gemini — 原生接口
  if (provider === 'gemini') {
    if (!apiKey) throw new Error('Gemini 需要 API Key 才能拉取模型列表');
    const base = resolveFetchBaseUrl(provider, baseUrl);
    const dynamicPrices = await getDynamicPricingOrEmpty(provider);
    const resp = await fetch(`${base}/v1beta/models`, { headers: { 'x-goog-api-key': apiKey } });
    if (!resp.ok) throw new Error(`Gemini API ${resp.status}`);
    const data = await resp.json();
    return (data.models || []).map((m) => {
      const id = m.name.replace(/^models\//, '');
      const known = lookupPricingFromMap(dynamicPrices, id) || getFallbackPricing(id) || {};
      return withContextLimit({ id, ...known }, m.inputTokenLimit);
    });
  }

  // Ollama — 专有 /api/tags 接口（本地无价格）
  if (provider === 'ollama') {
    const url = validateModelFetchBaseUrl(provider, baseUrl || OLLAMA_DEFAULT_BASE_URL);
    const resp = await fetch(`${url}/api/tags`);
    if (!resp.ok) throw new Error(`Ollama API ${resp.status}`);
    const data = await resp.json();
    return (data.models || []).map((m) => ({ id: m.name }));
  }

  // OpenAI-compatible 一族
  const defaultBase = OPENAI_COMPATIBLE_BASE_URLS[provider];
  if (defaultBase !== undefined) {
    const base = validateModelFetchBaseUrl(provider, baseUrl || defaultBase);
    return fetchOpenAICompatibleModels(LOCAL_V1_PROVIDERS.has(provider) ? `${base}/v1` : base, apiKey, provider);
  }

  throw new Error(`不支持的 provider: ${provider}`);
}

/**
 * 按配置组发一次最小请求验证连通性。
 * complete 只按 configScope 取 provider / api_key / base_url，llmConfig 须是该组解析后的有效配置，仅用于校验与补全模型。
 *
 * @param {object} llmConfig
 * @param {'main'|'aux'|'writing'|'writing-aux'} configScope
 */
export async function verifyLlmConnection(llmConfig, configScope) {
  const baseUrl = validateModelFetchBaseUrl(llmConfig.provider, llmConfig.base_url || DEFAULT_BASE_URLS[llmConfig.provider] || '');

  let model = llmConfig.model;
  if (!model) {
    const models = await fetchModels(llmConfig.provider, llmConfig.api_key, baseUrl);
    model = models[0]?.id || '';
  }
  if (!model) throw new Error('当前 provider 没有可用模型');

  await complete([{ role: 'user', content: 'ping' }], { configScope, model, signal: AbortSignal.timeout(20_000) });
}

/** 用已解析的单个模型配置（含 api_key）发一次最小请求验证连通性 */
export function verifyModelConnection(modelConfig, configScope) {
  return verifyLlmConnection({
    provider: modelConfig.provider,
    api_key: (modelConfig.provider && modelConfig.api_key) || '',
    base_url: modelConfig.base_url || '',
    model: modelConfig.model || '',
  }, configScope);
}
