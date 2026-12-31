import { PROVIDERS, getProvider, isLocalProvider } from '../../../../shared/providers.mjs';
import { getThinkingOptions } from '../../../../shared/thinking-levels.mjs';

export const LLM_PROVIDERS = PROVIDERS.map(({ id, label }) => ({ value: id, label }));

const XIAOMI_CODING_HINT = {
  summary: '小米 MiMo Token Plan 的 Key 以 tp- 开头，与按量付费的 Key 不通用。请选和订阅地区一致的服务商。',
  links: [
    { label: '打开 Token Plan 控制台', url: 'https://platform.xiaomimimo.com/token-plan' },
    { label: '查看 MiMo 接口文档', url: 'https://mimo.mi.com/docs/en-US/api/chat/openai-api' },
  ],
};

const PROVIDER_HINTS = {
  'kimi-coding': {
    links: [
      { label: '打开 Kimi Code 控制台', url: 'https://www.kimi.com/code/console' },
      { label: '查看 Kimi 接入文档', url: 'https://www.kimi.com/code/docs/en/kimi-code/models.html' },
      { label: '打开 Kimi 登录页', url: 'https://www.kimi.com/code/en' },
    ],
  },
  'glm-coding': {
    links: [
      { label: '打开 Z.AI 控制台', url: 'https://z.ai/manage-apikey/apikey-list' },
      { label: '查看 GLM Coding 文档', url: 'https://docs.z.ai/devpack/quick-start' },
      { label: '查看配置说明', url: 'https://zcode.z.ai/docs/configuration' },
    ],
  },
  qwen: {
    links: [
      { label: '打开阿里云百炼控制台', url: 'https://bailian.console.aliyun.com/' },
      { label: '查看 OpenAI 兼容文档', url: 'https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope' },
    ],
  },
  xiaomi: {
    summary: '小米 MiMo 官方接口，按量付费；Token Plan 的 Key（tp- 开头）请选 Xiaomi Coding Plan。',
    links: [
      { label: '查看 MiMo 接口文档', url: 'https://mimo.mi.com/docs/en-US/api/chat/openai-api' },
    ],
  },
  'xiaomi-coding': XIAOMI_CODING_HINT,
};

function getProviderHint(provider) {
  const info = getProvider(provider);
  if (!info) return null;
  if (info.family !== 'minimax-coding') return PROVIDER_HINTS[info.family] ?? null;
  const base = info.consoleUrl;
  return {
    links: [
      { label: '打开 M Plan 文档', url: `${base}/docs/m-plan/intro` },
      { label: '查看 Anthropic 兼容文档', url: `${base}/docs/api-reference/text-anthropic-api` },
      { label: '打开 MiniMax 控制台', url: `${base}/` },
    ],
  };
}

export const NAV_KEY = {
  LLM: 'llm',
  FEATURES: 'features',
  PROMPT: 'prompt',
  THEME: 'theme',
  CSS: 'css',
  REGEX: 'regex',
  IMPORT_EXPORT: 'import_export',
  PROVIDER_SAFETY: 'provider_safety',
  ABOUT: 'about',
};

export const NAV_SECTIONS = [
  { key: NAV_KEY.LLM, label: '模型' },
  { key: NAV_KEY.FEATURES, label: '功能配置' },
  { key: NAV_KEY.PROMPT, label: '全局提示词' },
  { key: NAV_KEY.THEME, label: '主题' },
  { key: NAV_KEY.CSS, label: '自定义 CSS' },
  { key: NAV_KEY.REGEX, label: '正则规则' },
  { key: NAV_KEY.IMPORT_EXPORT, label: '导入导出' },
  { key: NAV_KEY.PROVIDER_SAFETY, label: '服务商安全信号' },
  { key: NAV_KEY.ABOUT, label: '关于' },
];

const local = PROVIDERS.filter(({ id }) => isLocalProvider(id));
export const LOCAL_PROVIDERS = local.map(({ id }) => id);
export const DEFAULT_BASE_URLS = Object.fromEntries(local.map(({ id, baseUrl }) => [id, baseUrl]));

export const SETTINGS_MODE = { CHAT: 'chat', WRITING: 'writing' };

export const DIARY_DATE_MODE = { VIRTUAL: 'virtual', REAL: 'real' };

export function getProviderDisplaySettings(provider, model, onThinkingLevelChange) {
  const isLocal = provider && LOCAL_PROVIDERS.includes(provider);
  const providerHint = getProviderHint(provider);
  // 思考强度档位的单一来源见 shared/thinking-levels.mjs，后端按同一张表校验与拼请求体
  const thinkingOptions = onThinkingLevelChange ? getThinkingOptions(provider, model) : [];

  return { isLocal, providerHint, thinkingOptions };
}
