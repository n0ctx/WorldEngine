import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger, formatMeta } from '../utils/logger.js';
import { normalizeSamplingValue, SAMPLING_PARAM_KEYS } from '../utils/constants.js';
import { normalizeThinkingLevel } from '../../shared/thinking-levels.mjs';
import { isSupportedProvider } from '../llm/providers/supported.js';

const log = createLogger('svc', 'green');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = process.env.WE_CONFIG_PATH
  || (process.env.WE_DATA_DIR
    ? path.resolve(process.env.WE_DATA_DIR, 'config.json')
    : path.resolve(__dirname, '..', '..', 'data', 'config.json'));

// 采样参数（shared/sampling-params.mjs）：null 表示不发送，由服务商用默认值
const DEFAULT_SAMPLING = Object.fromEntries(SAMPLING_PARAM_KEYS.map((key) => [key, null]));

const DEFAULT_AUX_LLM = {
  provider: null,
  provider_models: {},
  base_url: null,
  model: null,
  thinking_level: null,
  temperature: null,
  max_tokens: null,
  sampling: structuredClone(DEFAULT_SAMPLING),
};

const DEFAULT_ASSISTANT = {
  model_source: 'main',
};

// 前端内置的动效包（frontend/src/core/motion/packs/），配置里只认这几个 id
const MOTION_PACK_IDS = ['liquid', 'signal', 'letterpress', 'dice'];

const DEFAULT_UI = {
  theme: 'nocturne',
  motion: 'liquid',
  font_size: 16,
  custom_css: '',
  show_thinking: true,
  auto_collapse_thinking: true,
  show_token_usage: false,
};

const DEFAULT_CONFIG = {
  version: 1,
  proxy_url: '',
  // 顶层共享 API Key 池：{ providerName: api_key }，所有 LLM/Embedding section 共用
  provider_keys: {},
  llm: {
    provider: 'openai',
    provider_models: {},
    base_url: '',
    model: '',
    max_tokens: 4096,
    temperature: 0.8,
    thinking_level: null,
    sampling: structuredClone(DEFAULT_SAMPLING),
  },
  ui: structuredClone(DEFAULT_UI),
  chapter_turn_size: 20,
  page_turn_size: 50,
  global_system_prompt: '',
  global_post_prompt: '',
  memory_expansion_enabled: true,
  local_recall_enabled: false,
  local_recall_shadow_enabled: false,
  short_term_token_budget: 8000,
  long_term_index_budget: 20000,
  state_injection_token_budget: 3000,
  suggestion_enabled: false,
  log_prompt: false,
  logging: {
    mode: 'metadata',
    max_preview_chars: 600,
    modules: {},
    prompt: {
      enabled: false,
    },
    llm_raw: {
      enabled: false,
    },
  },
  writing: {
    global_system_prompt: '',
    global_post_prompt: '',
    chapter_turn_size: null,
    page_turn_size: null,
    short_term_token_budget: null,
    suggestion_enabled: false,
    memory_expansion_enabled: true,
    local_recall_enabled: false,
    long_term_index_budget: 20000,
    danmaku: { enabled: false, count: 5, speed: 'normal' },
    ui: { show_thinking: true, auto_collapse_thinking: true, show_token_usage: false },
    llm: {
      provider: null,
      provider_models: {},
      base_url: null,
      model: '',
      temperature: null,
      max_tokens: null,
      thinking_level: null,
      sampling: structuredClone(DEFAULT_SAMPLING),
    },
    aux_llm: structuredClone(DEFAULT_AUX_LLM),
  },
  diary: {
    chat: { enabled: false, date_mode: 'virtual' },
    writing: { enabled: false, date_mode: 'virtual' },
  },
  aux_llm: structuredClone(DEFAULT_AUX_LLM),
  assistant: structuredClone(DEFAULT_ASSISTANT),
  // 弹幕彩蛋：每轮回复后由副模型生成「观众弹幕」，纯前端临时特效，不持久化。
  // speed: 'slow' | 'normal' | 'fast'（仅决定前端滚动时长）
  danmaku: { enabled: false, count: 5, speed: 'normal' },
};

const DEFAULT_WRITING = {
  global_system_prompt: '',
  global_post_prompt: '',
  chapter_turn_size: null,
  page_turn_size: null,
  short_term_token_budget: null,
  suggestion_enabled: false,
  memory_expansion_enabled: true,
  local_recall_enabled: false,
  long_term_index_budget: 20000,
  danmaku: { enabled: false, count: 5, speed: 'normal' },
  ui: { show_thinking: true, auto_collapse_thinking: true, show_token_usage: false },
  llm: {
    provider: null,
    provider_models: {},
    base_url: null,
    model: '',
    temperature: null,
    max_tokens: null,
    thinking_level: null,
    sampling: structuredClone(DEFAULT_SAMPLING),
  },
  aux_llm: structuredClone(DEFAULT_AUX_LLM),
};

const DEFAULT_DIARY = {
  chat: { enabled: false, date_mode: 'virtual' },
  writing: { enabled: false, date_mode: 'virtual' },
};

const DEFAULT_LOGGING = {
  mode: 'metadata',
  max_preview_chars: 600,
  modules: {},
  prompt: {
    enabled: false,
  },
  llm_raw: {
    enabled: false,
  },
};

/**
 * 深度合并 source 到 target，只覆盖已有字段层级
 */
function deepMerge(target, source) {
  const result = { ...target };
  for (const key of Object.keys(source)) {
    if (
      source[key] !== null &&
      typeof source[key] === 'object' &&
      !Array.isArray(source[key]) &&
      typeof result[key] === 'object' &&
      result[key] !== null &&
      !Array.isArray(result[key])
    ) {
      result[key] = deepMerge(result[key], source[key]);
    } else {
      result[key] = source[key];
    }
  }
  return result;
}

// 解析、迁移后的配置，按文件修改时间失效：本进程写入时直接更新，文件被外部改动后下次读取重新解析
let cached = null;

function writeConfigFile(config) {
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  const tmpPath = `${CONFIG_PATH}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(config, null, 2), 'utf-8');
  fs.renameSync(tmpPath, CONFIG_PATH);
  cached = { mtimeMs: fs.statSync(CONFIG_PATH).mtimeMs, config: structuredClone(config) };
}

function ensurePlainObject(value, fallback = {}) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : fallback;
}

function normalizePositiveInteger(value, fallback, { min = 1, max = 100000 } = {}) {
  if (value == null) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

function normalizeTemperature(value, fallback) {
  if (value == null) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(2, Math.max(0, number));
}

function normalizeSampling(value) {
  const src = ensurePlainObject(value);
  return Object.fromEntries(SAMPLING_PARAM_KEYS.map((key) => [key, normalizeSamplingValue(key, src[key])]));
}

// 迁移旧档位；当前模型不支持的档位回到「自动」。
function normalizeSectionThinkingLevel(section) {
  if (section?.thinking_level == null) return false;
  const level = normalizeThinkingLevel(section.provider, section.thinking_level, section.model);
  if (level === section.thinking_level) return false;
  section.thinking_level = level;
  return true;
}

function isUnknownProvider(provider) {
  return !!provider && !isSupportedProvider(provider);
}

// 已不支持的服务商（如早已下线的 openai_compatible）回到该组默认，设置页可正常打开，不留到对话时才报错
function resetUnsupportedProvider(section, defaults) {
  if (!isUnknownProvider(section?.provider)) return false;
  Object.assign(section, { provider: defaults.provider, base_url: defaults.base_url, model: defaults.model, thinking_level: null });
  return true;
}

function assertSupportedProviders(patch) {
  for (const section of [patch.llm, patch.aux_llm, patch.writing?.llm, patch.writing?.aux_llm]) {
    if (isUnknownProvider(section?.provider)) throw new Error(`不支持的 provider: ${section.provider}`);
  }
}

function normalizeLlmSection(section, defaults) {
  const src = ensurePlainObject(section);
  const normalized = {
    ...defaults,
    ...src,
    provider: src.provider == null ? defaults.provider : String(src.provider),
    provider_models: ensurePlainObject(src.provider_models),
    base_url: src.base_url == null ? defaults.base_url : String(src.base_url),
    model: src.model == null ? defaults.model : String(src.model),
    ...(Object.hasOwn(defaults, 'max_tokens')
      ? { max_tokens: normalizePositiveInteger(src.max_tokens, defaults.max_tokens, { min: 1, max: 200000 }) }
      : {}),
    ...(Object.hasOwn(defaults, 'temperature')
      ? { temperature: normalizeTemperature(src.temperature, defaults.temperature) }
      : {}),
    ...(Object.hasOwn(defaults, 'sampling') ? { sampling: normalizeSampling(src.sampling) } : {}),
  };
  normalizeSectionThinkingLevel(normalized);
  return normalized;
}

// ui 里需要纠正的取值：旧主题名迁到默认主题，未知的动效包回落默认；返回是否改动过
function normalizeUiValues(ui) {
  let dirty = false;
  if (ui.theme === 'dark' || ui.theme === 'parchment') {
    ui.theme = DEFAULT_UI.theme;
    dirty = true;
  }
  if (!MOTION_PACK_IDS.includes(ui.motion)) {
    ui.motion = DEFAULT_UI.motion;
    dirty = true;
  }
  return dirty;
}

function normalizeConfigForPersist(config) {
  const normalized = ensurePlainObject(config, structuredClone(DEFAULT_CONFIG));
  normalized.provider_keys = ensurePlainObject(normalized.provider_keys);
  normalized.llm = normalizeLlmSection(normalized.llm, DEFAULT_CONFIG.llm);
  normalized.aux_llm = normalizeLlmSection(normalized.aux_llm, DEFAULT_AUX_LLM);
  normalized.writing = ensurePlainObject(normalized.writing, structuredClone(DEFAULT_WRITING));
  normalized.writing.llm = normalizeLlmSection(normalized.writing.llm, DEFAULT_WRITING.llm);
  normalized.writing.aux_llm = normalizeLlmSection(normalized.writing.aux_llm, DEFAULT_WRITING.aux_llm);
  normalized.ui = { ...structuredClone(DEFAULT_UI), ...ensurePlainObject(normalized.ui) };
  normalizeUiValues(normalized.ui);
  normalized.logging = { ...structuredClone(DEFAULT_LOGGING), ...ensurePlainObject(normalized.logging) };
  normalized.chapter_turn_size = normalizePositiveInteger(
    normalized.chapter_turn_size,
    DEFAULT_CONFIG.chapter_turn_size,
    { min: 1, max: 1000 },
  );
  normalized.page_turn_size = normalizePositiveInteger(
    normalized.page_turn_size,
    DEFAULT_CONFIG.page_turn_size,
    { min: 1, max: 10000 },
  );
  normalized.short_term_token_budget = normalizePositiveInteger(
    normalized.short_term_token_budget,
    DEFAULT_CONFIG.short_term_token_budget,
    { min: 1000, max: 200000 },
  );
  normalized.long_term_index_budget = normalizePositiveInteger(
    normalized.long_term_index_budget,
    DEFAULT_CONFIG.long_term_index_budget,
    { min: 2000, max: 500000 },
  );
  normalized.state_injection_token_budget = normalizePositiveInteger(
    normalized.state_injection_token_budget,
    DEFAULT_CONFIG.state_injection_token_budget,
    { min: 500, max: 50000 },
  );
  // writing 侧为 null 时继承 chat 顶层预算：null 原样保留，非法值同样回退 null
  normalized.writing.short_term_token_budget = normalized.writing.short_term_token_budget == null
    ? null
    : normalizePositiveInteger(normalized.writing.short_term_token_budget, null, { min: 1000, max: 200000 });
  normalized.writing.long_term_index_budget = normalizePositiveInteger(
    normalized.writing.long_term_index_budget, DEFAULT_WRITING.long_term_index_budget, { min: 2000, max: 500000 },
  );
  return normalized;
}

/**
 * 把指定 section 残留的 provider_keys 合并到顶层共享池，然后删除 section 内副本。
 * 优先保留已存在的顶层值（不覆盖）。返回 true 表示发生了变更。
 */
function mergeSectionKeys(section, sharedKeys) {
  if (!section || typeof section !== 'object') return false;
  let dirty = false;
  if ('api_key' in section) {
    if (section.api_key && section.provider && !sharedKeys[section.provider]) {
      sharedKeys[section.provider] = section.api_key;
    }
    delete section.api_key;
    dirty = true;
  }
  if (section.provider_keys && typeof section.provider_keys === 'object') {
    for (const [provider, key] of Object.entries(section.provider_keys)) {
      if (key && !sharedKeys[provider]) {
        sharedKeys[provider] = key;
      }
    }
    delete section.provider_keys;
    dirty = true;
  }
  return dirty;
}

const LEGACY_CONFIG_KEYS = [
  'memory_recall_max_sessions',
  'context_compress_rounds',
  'context_history_rounds',
  'long_term_memory_enabled',
  'embedding',
  'table_memory_enabled',
  'table_memory_row_limits',
];
const LEGACY_WRITING_KEYS = [
  'memory_recall_max_sessions',
  'context_history_rounds',
  'long_term_memory_enabled',
  'saved_nearby_recall_enabled',
  'table_memory_enabled',
  'table_memory_row_limits',
];

function migrateConfig(config) {
  let dirty = false;

  // 顶层共享 key 池先规范化成对象，后续读写才安全
  const priorProviderKeys = config.provider_keys;
  config.provider_keys = ensurePlainObject(priorProviderKeys);
  if (config.provider_keys !== priorProviderKeys) dirty = true;

  const writingSection = ensurePlainObject(config.writing);

  // 删除已废弃的旧配置键（短期记忆改用 token 预算、长期记忆/向量检索已下线），
  // 以及已下线的 openai_compatible 共享 key（用到它的 section 在下方回到默认服务商）
  const deletions = [
    ...LEGACY_CONFIG_KEYS.map((key) => [config, key]),
    ...LEGACY_WRITING_KEYS.map((key) => [writingSection, key]),
    [config.provider_keys, 'openai_compatible'],
  ];
  for (const [obj, key] of deletions) {
    if (key in obj) {
      delete obj[key];
      dirty = true;
    }
  }

  // 把旧版各 section 的 key 收拢到顶层共享池，未知服务商回到默认，并清掉服务商不支持的思考档位
  const sections = [
    [config.llm, DEFAULT_CONFIG.llm],
    [config.aux_llm, DEFAULT_AUX_LLM],
    [config.writing?.llm, DEFAULT_WRITING.llm],
    [config.writing?.aux_llm, DEFAULT_WRITING.aux_llm],
  ];
  for (const [section, defaults] of sections) {
    const changed = [
      mergeSectionKeys(section, config.provider_keys),
      resetUnsupportedProvider(section, defaults),
      normalizeSectionThinkingLevel(section),
    ];
    dirty = changed.includes(true) || dirty;
  }

  // 对话 / 写作显示设置拆分前只有顶层 ui：写作还没有自己的 ui 时继承旧值，不落回默认的关闭
  const legacyUi = ensurePlainObject(config.ui, null);
  if (config.writing === writingSection && !writingSection.ui && legacyUi) {
    writingSection.ui = Object.fromEntries(Object.entries(DEFAULT_WRITING.ui).map(([key, value]) => [key, legacyUi[key] ?? value]));
    dirty = true;
  }

  return dirty;
}

function normalizeLogging(config) {
  let dirty = false;
  if (!config.logging || typeof config.logging !== 'object' || Array.isArray(config.logging)) {
    config.logging = structuredClone(DEFAULT_LOGGING);
    dirty = true;
  } else {
    const prevPromptEnabled = !!config.logging.prompt?.enabled;
    const prevLlmRawEnabled = !!config.logging.llm_raw?.enabled;
    config.logging = {
      ...structuredClone(DEFAULT_LOGGING),
      ...config.logging,
      modules: config.logging.modules && typeof config.logging.modules === 'object' && !Array.isArray(config.logging.modules)
        ? { ...config.logging.modules }
        : {},
      prompt: {
        ...DEFAULT_LOGGING.prompt,
        ...(config.logging.prompt && typeof config.logging.prompt === 'object' ? config.logging.prompt : {}),
      },
      llm_raw: {
        ...DEFAULT_LOGGING.llm_raw,
        ...(config.logging.llm_raw && typeof config.logging.llm_raw === 'object' ? config.logging.llm_raw : {}),
      },
    };
    if (config.logging.prompt.enabled !== prevPromptEnabled || config.logging.llm_raw.enabled !== prevLlmRawEnabled) {
      dirty = true;
    }
  }

  if (config.log_prompt === true && !config.logging.prompt.enabled) {
    config.logging.prompt.enabled = true;
    dirty = true;
  }
  if (config.logging.mode !== 'metadata' && config.logging.mode !== 'raw') {
    config.logging.mode = DEFAULT_LOGGING.mode;
    dirty = true;
  }

  const previewChars = Number(config.logging.max_preview_chars);
  if (!Number.isFinite(previewChars) || previewChars < 120) {
    config.logging.max_preview_chars = DEFAULT_LOGGING.max_preview_chars;
    dirty = true;
  } else if (previewChars !== config.logging.max_preview_chars) {
    config.logging.max_preview_chars = Math.floor(previewChars);
    dirty = true;
  }
  return dirty;
}

function normalizeConfigSections(config) {
  let dirty = false;
  if (!config.ui || typeof config.ui !== 'object') {
    config.ui = structuredClone(DEFAULT_UI);
    dirty = true;
  } else {
    config.ui = { ...DEFAULT_UI, ...config.ui };
    if (normalizeUiValues(config.ui)) dirty = true;
  }

  // 补全 writing 命名空间（旧配置文件无此字段）
  if (!config.writing || typeof config.writing !== 'object') {
    config.writing = structuredClone(DEFAULT_WRITING);
  } else {
    for (const key of ['llm', 'aux_llm']) {
      if (!config.writing[key] || typeof config.writing[key] !== 'object') {
        config.writing[key] = structuredClone(DEFAULT_WRITING[key]);
      }
      if (!config.writing[key].provider_models || typeof config.writing[key].provider_models !== 'object') {
        config.writing[key].provider_models = {};
      }
    }
    config.writing = {
      ...DEFAULT_WRITING,
      ...config.writing,
      llm: {
        ...DEFAULT_WRITING.llm,
        ...config.writing.llm,
        provider_models: { ...config.writing.llm.provider_models },
      },
      aux_llm: {
        ...DEFAULT_WRITING.aux_llm,
        ...config.writing.aux_llm,
        provider_models: { ...config.writing.aux_llm.provider_models },
      },
    };
  }

  // 补全 diary 命名空间（旧配置文件无此字段）
  if (!config.diary || typeof config.diary !== 'object') {
    config.diary = structuredClone(DEFAULT_DIARY);
  } else {
    config.diary = {
      chat: { ...DEFAULT_DIARY.chat, ...(config.diary.chat || {}) },
      writing: { ...DEFAULT_DIARY.writing, ...(config.diary.writing || {}) },
    };
  }

  // 补全 aux_llm 命名空间（新增字段）
  if (!config.aux_llm || typeof config.aux_llm !== 'object') {
    config.aux_llm = structuredClone(DEFAULT_AUX_LLM);
  } else {
    if (!config.aux_llm.provider_models || typeof config.aux_llm.provider_models !== 'object') {
      config.aux_llm.provider_models = {};
    }
    config.aux_llm = {
      ...DEFAULT_AUX_LLM,
      ...config.aux_llm,
      provider_models: { ...config.aux_llm.provider_models },
    };
  }

  // 补全 assistant 命名空间（新增字段）
  if (!config.assistant || typeof config.assistant !== 'object') {
    config.assistant = structuredClone(DEFAULT_ASSISTANT);
  } else {
    config.assistant = { ...DEFAULT_ASSISTANT, ...config.assistant };
  }

  // 弹幕配置兜底：旧 config.json 无此段时补默认，保证读取处永远拿到对象
  if (!config.danmaku || typeof config.danmaku !== 'object' || Array.isArray(config.danmaku)) {
    config.danmaku = structuredClone(DEFAULT_CONFIG.danmaku);
    dirty = true;
  }

  return dirty;
}

/**
 * 读取当前配置，不存在则初始化默认配置并写入文件；每次返回独立副本，调用方可随意修改
 */
export function getConfig() {
  const stat = fs.statSync(CONFIG_PATH, { throwIfNoEntry: false });
  if (!stat) {
    writeConfigFile(DEFAULT_CONFIG);
  } else if (cached?.mtimeMs !== stat.mtimeMs) {
    const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
    // 三步都要执行，任一步改动过就回写
    const dirty = [migrateConfig(config), normalizeLogging(config), normalizeConfigSections(config)].includes(true);
    if (dirty) {
      writeConfigFile(config);
    } else {
      cached = { mtimeMs: stat.mtimeMs, config };
    }
  }
  return structuredClone(cached.config);
}

/**
 * 部分更新配置（深度合并），返回更新后的完整配置
 */
export function updateConfig(patch) {
  const current = getConfig();
 if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
 throw new Error('配置更新必须是对象');
 }
  assertSupportedProviders(patch);
 const merged = normalizeConfigForPersist(deepMerge(current, patch));
 writeConfigFile(merged);
  log.info(`config.update  ${formatMeta({ keys: Object.keys(patch ?? {}) })}`);
  return merged;
}

/** 取得 chat / writing 各自有效的「每章轮数」：writing.chapter_turn_size 为 null 时继承 chat 顶层。 */
export function getEffectiveChapterTurnSize(mode = 'chat') {
  const c = getConfig();
  const top = c.chapter_turn_size;
  if (mode === 'writing') {
    const w = c.writing?.chapter_turn_size;
    return w == null ? top : w;
  }
  return top;
}

/** 读取顶层共享 provider_keys 中指定 provider 的 key */
export function getProviderKey(provider) {
  if (!provider) return '';
  const config = getConfig();
  return config.provider_keys?.[provider] || '';
}

/**
 * 写入指定 provider 的 API Key 到顶层共享池
 * 所有 LLM/Embedding section 共用，不再按 section 区分
 */
export function updateProviderKey(provider, key) {
  if (!provider || typeof provider !== 'string') {
    throw new Error('provider 必须为字符串');
  }
  const current = getConfig();
  if (!current.provider_keys || typeof current.provider_keys !== 'object') {
    current.provider_keys = {};
  }
  current.provider_keys[provider] = key;
  writeConfigFile(normalizeConfigForPersist(current));
  log.info(`config.update_provider_key  ${formatMeta({ provider, hasKey: !!key })}`);
  return current;
}

/** 把一个模型配置段转成调用用的 { provider, api_key, base_url, model, temperature, max_tokens, sampling[, thinking_level] } */
function toEffectiveLlm(config, section, { withThinking = true } = {}) {
  const effective = {
    provider: section.provider,
    api_key: config.provider_keys?.[section.provider] || '',
    base_url: section.base_url,
    model: section.model,
    temperature: section.temperature ?? null,
    max_tokens: section.max_tokens ?? null,
    sampling: section.sampling ?? null,
  };
  if (withThinking) effective.thinking_level = section.thinking_level ?? null;
  return effective;
}

/**
 * 获取有效的副模型(aux_llm)配置
 * 若副模型未配置(provider=null)，则回退到主模型配置
 */
export function getAuxLlmConfig() {
  const config = getConfig();
  const auxLlm = config.aux_llm;

  // 副模型未配置，回退主模型
  return toEffectiveLlm(config, auxLlm.provider ? auxLlm : config.llm);
}

/**
 * 获取有效的写作主模型(writing.llm)配置
 * 若写作主模型未配置(provider=null)，则回退到对话主模型配置
 */
export function getWritingLlmConfig() {
  const config = getConfig();
  const writingLlm = config.writing?.llm ?? {};

  return toEffectiveLlm(config, writingLlm.provider ? writingLlm : config.llm, { withThinking: false });
}

/**
 * 获取有效的写作副模型(writing.aux_llm)配置
 * 回退链：writing.aux_llm → aux_llm → 对话主模型(llm)
 */
export function getWritingAuxLlmConfig() {
  const config = getConfig();
  const writingAux = config.writing?.aux_llm ?? {};

  if (writingAux.provider) return toEffectiveLlm(config, writingAux);

  // 回退到对话副模型（getAuxLlmConfig 内部再次回退到对话主模型）
  return getAuxLlmConfig();
}
