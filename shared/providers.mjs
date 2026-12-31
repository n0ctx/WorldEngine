import { OLLAMA_DEFAULT_BASE_URL, LMSTUDIO_DEFAULT_BASE_URL, LLAMACPP_DEFAULT_BASE_URL } from './runtime-constants.mjs';

// id 是持久化身份（密钥、已选模型、接口地址），family 只用于共享能力。顺序即设置页顺序。
function provider(id, label, baseUrl, adapter = 'openai-compatible') {
  return Object.freeze({ id, label, baseUrl, adapter, family: id });
}

function plan(family, name, adapter, regions) {
  return regions.map(([id, region, baseUrl, consoleUrl]) => Object.freeze({
    id, label: `${name}（${region}）`, baseUrl, adapter, family, consoleUrl,
  }));
}

export const PROVIDERS = Object.freeze([
  provider('openai', 'OpenAI', 'https://api.openai.com/v1'),
  provider('anthropic', 'Anthropic', 'https://api.anthropic.com', 'anthropic'),
  provider('gemini', 'Google Gemini', 'https://generativelanguage.googleapis.com', 'gemini'),
  provider('openrouter', 'OpenRouter', 'https://openrouter.ai/api/v1'),
  provider('deepseek', 'DeepSeek', 'https://api.deepseek.com'),
  provider('grok', 'Grok (xAI)', 'https://api.x.ai/v1'),
  provider('siliconflow', 'SiliconFlow', 'https://api.siliconflow.cn/v1'),
  provider('qwen', 'Qwen (阿里云百炼)', 'https://dashscope.aliyuncs.com/compatible-mode/v1'),
  provider('xiaomi', 'Xiaomi (小米)', 'https://api.xiaomimimo.com/v1'),
  ...plan('xiaomi-coding', 'Xiaomi Coding Plan', 'openai-compatible', [
    ['xiaomi-coding', '国内', 'https://token-plan-cn.xiaomimimo.com/v1'],
    ['xiaomi-coding-sgp', '新加坡', 'https://token-plan-sgp.xiaomimimo.com/v1'],
    ['xiaomi-coding-ams', '欧洲', 'https://token-plan-ams.xiaomimimo.com/v1'],
  ]),
  provider('glm', 'GLM (智谱)', 'https://api.z.ai/api/paas/v4'),
  provider('glm-coding', 'GLM Coding Plan (智谱)', 'https://api.z.ai/api/coding/paas/v4'),
  provider('kimi', 'Kimi (月之暗面)', 'https://api.moonshot.cn/v1'),
  provider('kimi-coding', 'Kimi Coding Plan', 'https://api.kimi.com/coding', 'anthropic'),
  provider('minimax', 'MiniMax', 'https://api.minimax.cn/v1'),
  ...plan('minimax-coding', 'MiniMax Coding Plan', 'anthropic', [
    ['minimax-coding', '国内', 'https://api.minimax.cn/anthropic', 'https://platform.minimax.cn'],
    ['minimax-coding-intl', '国际', 'https://api.minimax.io/anthropic', 'https://platform.minimax.io'],
  ]),
  provider('ollama', 'Ollama（本地）', OLLAMA_DEFAULT_BASE_URL, 'local'),
  provider('lmstudio', 'LM Studio（本地）', LMSTUDIO_DEFAULT_BASE_URL, 'local'),
  provider('llamacpp', 'llama.cpp（本地）', LLAMACPP_DEFAULT_BASE_URL, 'local'),
]);

const byId = new Map(PROVIDERS.map((item) => [item.id, item]));
export const getProvider = (id) => byId.get(id);
export const isLocalProvider = (id) => getProvider(id)?.adapter === 'local';
export const providerFamily = (id) => getProvider(id)?.family ?? id;
export const DEFAULT_BASE_URLS = Object.freeze(Object.fromEntries(PROVIDERS.map(({ id, baseUrl }) => [id, baseUrl])));
