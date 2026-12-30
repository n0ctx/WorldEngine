import { getConfig } from './config.js';

// 导出和导入共用白名单。默认值只用于导出；导入时忽略类型不符的字段。
const text = { fallback: '', accepts: value => typeof value === 'string' };
const nullableText = { fallback: null, accepts: value => value === null || typeof value === 'string' };
const nullableNumber = { fallback: null, accepts: value => value === null || typeof value === 'number' };
const prompts = { global_system_prompt: text, global_post_prompt: text };
const chatFields = {
  ...prompts,
  short_term_token_budget: { accepts: value => typeof value === 'number' },
  memory_expansion_enabled: { fallback: true, accepts: value => typeof value === 'boolean' },
};
const writingFields = {
  ...prompts,
  short_term_token_budget: nullableNumber,
};
const writingLlmFields = {
  provider: nullableText,
  provider_models: { fallback: {}, accepts: value => isObject(value) && !Array.isArray(value) },
  base_url: nullableText,
  model: text,
  temperature: nullableNumber,
  max_tokens: nullableNumber,
  thinking_level: nullableText,
  // 配置层规整采样参数。旧版有 llm 但缺采样组时也写入 undefined，恢复为不发送。
  sampling: { fallback: null, accepts: () => true },
};

function isObject(value) {
  return value !== null && typeof value === 'object';
}

function exportFields(source, fields) {
  const result = {};
  for (const [key, rule] of Object.entries(fields)) {
    result[key] = 'fallback' in rule ? source[key] ?? structuredClone(rule.fallback) : source[key];
  }
  return result;
}

function importFields(source, fields) {
  const patch = {};
  for (const [key, rule] of Object.entries(fields)) {
    if (rule.accepts(source[key])) patch[key] = source[key];
  }
  return patch;
}

export function exportGlobalConfig(mode) {
  const config = getConfig();
  if (mode !== 'writing') return { config: exportFields(config, chatFields) };
  const writing = config.writing ?? {};
  return {
    writing: {
      ...exportFields(writing, writingFields),
      llm: exportFields(writing.llm ?? {}, writingLlmFields),
    },
  };
}

/** 旧设置文件可能只有样式和规则；没有可导入字段时不读写配置文件。 */
export function buildGlobalConfigPatch(data, mode) {
  if (mode === 'writing') {
    if (!isObject(data.writing)) return null;
    const patch = importFields(data.writing, writingFields);
    if (isObject(data.writing.llm)) patch.llm = importFields(data.writing.llm, writingLlmFields);
    return Object.keys(patch).length ? { writing: patch } : null;
  }
  if (!isObject(data.config)) return null;
  const patch = importFields(data.config, chatFields);
  return Object.keys(patch).length ? patch : null;
}
