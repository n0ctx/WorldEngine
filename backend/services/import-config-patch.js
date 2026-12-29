function buildPromptConfigPatch(config) {
  const patch = {};
  if (typeof config.global_system_prompt === 'string') patch.global_system_prompt = config.global_system_prompt;
  if (typeof config.global_post_prompt === 'string') patch.global_post_prompt = config.global_post_prompt;
  return patch;
}

function buildChatConfigPatch(config) {
  const patch = buildPromptConfigPatch(config);
  if (typeof config.short_term_token_budget === 'number') patch.short_term_token_budget = config.short_term_token_budget;
  if (typeof config.memory_expansion_enabled === 'boolean') patch.memory_expansion_enabled = config.memory_expansion_enabled;
  return patch;
}

function buildWritingConfigPatch(writing) {
  const patch = buildPromptConfigPatch(writing);
  if (writing.short_term_token_budget === null || typeof writing.short_term_token_budget === 'number') {
    patch.short_term_token_budget = writing.short_term_token_budget;
  }
  if (writing.llm && typeof writing.llm === 'object') {
    const llmPatch = {};
    if (writing.llm.provider === null || typeof writing.llm.provider === 'string') llmPatch.provider = writing.llm.provider;
    if (writing.llm.provider_models && typeof writing.llm.provider_models === 'object' && !Array.isArray(writing.llm.provider_models)) {
      llmPatch.provider_models = writing.llm.provider_models;
    }
    if (writing.llm.base_url === null || typeof writing.llm.base_url === 'string') llmPatch.base_url = writing.llm.base_url;
    if (typeof writing.llm.model === 'string') llmPatch.model = writing.llm.model;
    if (writing.llm.temperature === null || typeof writing.llm.temperature === 'number') llmPatch.temperature = writing.llm.temperature;
    if (writing.llm.max_tokens === null || typeof writing.llm.max_tokens === 'number') llmPatch.max_tokens = writing.llm.max_tokens;
    if (writing.llm.thinking_level === null || typeof writing.llm.thinking_level === 'string') llmPatch.thinking_level = writing.llm.thinking_level;
    // 取值由配置层按 shared/sampling-params.mjs 规整；文件里没有这一组（旧版导出）时回到不发送
    llmPatch.sampling = writing.llm.sampling;
    patch.llm = llmPatch;
  }
  return patch;
}

/** 旧设置文件可能只有样式和规则；没有可导入字段时不读写配置文件。 */
export function buildGlobalConfigPatch(data, mode) {
  if (mode === 'writing') {
    if (!data.writing || typeof data.writing !== 'object') return null;
    const patch = buildWritingConfigPatch(data.writing);
    return Object.keys(patch).length ? { writing: patch } : null;
  }
  if (!data.config || typeof data.config !== 'object') return null;
  const patch = buildChatConfigPatch(data.config);
  return Object.keys(patch).length ? patch : null;
}
