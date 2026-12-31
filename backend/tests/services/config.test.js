import test, { after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { createTestSandbox, freshImport } from '../helpers/test-env.js';

const sandbox = createTestSandbox('config-service');
sandbox.setEnv();
const { getConfig, updateConfig } = await freshImport('backend/services/config.js');

after(() => sandbox.cleanup());

test('同一修改时间替换配置后，更新其他项不覆盖外部修改', () => {
  const file = sandbox.configPath;
  const stamp = new Date('2025-01-01T00:00:00Z');
  updateConfig({ global_system_prompt: 'old' });
  fs.utimesSync(file, stamp, stamp);
  const current = getConfig();
  const next = file + '.next';
  fs.writeFileSync(next, JSON.stringify({ ...current, global_system_prompt: 'new' }, null, 2));
  fs.utimesSync(next, stamp, stamp);
  fs.renameSync(next, file);
  updateConfig({ short_term_token_budget: 9000 });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).global_system_prompt, 'new');
});

test('缺少配置文件时写入默认值并返回独立对象', () => {
  fs.rmSync(sandbox.configPath, { force: true });

  const config = getConfig();
  assert.equal(config.ui.theme, 'nocturne');
  assert.deepEqual(config.danmaku, { enabled: false, count: 5, speed: 'normal' });
  assert.equal(config.short_term_token_budget, 8000);
  assert.equal(config.long_term_index_budget, 20000);
  assert.equal(config.writing.short_term_token_budget, null);
  assert.deepEqual(sandbox.readConfig(), config);

  config.ui.theme = 'changed';
  assert.equal(getConfig().ui.theme, 'nocturne');
});

test('动效包默认墨流；保存与读取时未知的动效包都回落默认', () => {
  fs.rmSync(sandbox.configPath, { force: true });
  assert.equal(getConfig().ui.motion, 'liquid');

  assert.equal(updateConfig({ ui: { motion: 'signal' } }).ui.motion, 'signal');
  assert.equal(getConfig().ui.motion, 'signal');
  assert.equal(updateConfig({ ui: { motion: 'dice' } }).ui.motion, 'dice');

  assert.equal(updateConfig({ ui: { motion: 'no-such-pack' } }).ui.motion, 'liquid');

  sandbox.writeConfig({ ui: { theme: 'nocturne', motion: 42 } });
  assert.equal(getConfig().ui.motion, 'liquid');
  assert.equal(sandbox.readConfig().ui.motion, 'liquid');
});

test('思考档位：保存与读取时，当前服务商不支持的档位都回到自动', () => {
  fs.rmSync(sandbox.configPath, { force: true });
  updateConfig({ llm: { provider: 'kimi-coding', thinking_level: 'effort_max' } });
  assert.equal(getConfig().llm.thinking_level, 'effort_max');

  const switched = updateConfig({ llm: { provider: 'grok' } });
  assert.equal(switched.llm.thinking_level, null);
  assert.equal(updateConfig({ llm: { thinking_level: 'effort_xhigh' } }).llm.thinking_level, 'effort_xhigh');

  sandbox.writeConfig({
    llm: { provider: 'xiaomi', model: 'mimo', thinking_level: 'effort_high' },
    aux_llm: { provider: 'anthropic', model: 'claude', thinking_level: 'budget_low' },
    writing: { llm: { provider: null, thinking_level: 'none' } },
  });
  const config = getConfig();
  assert.equal(config.llm.thinking_level, null);
  assert.equal(config.aux_llm.thinking_level, 'budget_low');
  assert.equal(config.writing.llm.thinking_level, null);
  assert.equal(sandbox.readConfig().llm.thinking_level, null);
});

test('Qwen4 RP 的旧中档在读取与保存时迁为低档，其他 llama.cpp 模型保留中档', () => {
  const old = { provider: 'llamacpp', model: 'qwen4-35b-rp', thinking_level: 'effort_medium' };
  sandbox.writeConfig({ llm: old, aux_llm: { ...old, model: 'qwen3.8-27b-ultra' }, writing: { llm: old } });
  const config = getConfig();
  assert.equal(config.llm.thinking_level, 'effort_low');
  assert.equal(config.aux_llm.thinking_level, 'effort_medium');
  assert.equal(config.writing.llm.thinking_level, 'effort_low');
  assert.equal(sandbox.readConfig().llm.thinking_level, 'effort_low');
  assert.equal(updateConfig({ llm: { thinking_level: 'effort_xhigh' } }).llm.thinking_level, 'effort_xhigh');
  assert.equal(updateConfig({ llm: { thinking_level: 'effort_medium' } }).llm.thinking_level, 'effort_low');
});

test('MiniMax 选 M4 时「关闭」思考存为低档，M3 与 DeepSeek-Flash 保留关闭', () => {
  sandbox.writeConfig({ llm: { provider: 'minimax-coding', model: 'MiniMax-M3', thinking_level: 'thinking_disabled' } });
  assert.equal(getConfig().llm.thinking_level, 'thinking_disabled');
  assert.equal(updateConfig({ llm: { model: 'DeepSeek-Flash' } }).llm.thinking_level, 'thinking_disabled');
  assert.equal(updateConfig({ llm: { model: 'MiniMax-M4' } }).llm.thinking_level, 'effort_low');
});

test('小米 Coding Plan 按已填的地区地址迁到对应服务商，Key 与模型一并带走', () => {
  const at = (region) => ({ provider: 'xiaomi-coding', model: 'mimo-v2.6-pro', base_url: `https://token-plan-${region}.xiaomimimo.com/v1` });
  sandbox.writeConfig({ provider_keys: { 'xiaomi-coding': 'tp-1' }, llm: at('sgp'), writing: { llm: at('ams') } });
  const config = getConfig();
  assert.deepEqual([config.llm.provider, config.llm.base_url, config.llm.model], ['xiaomi-coding-sgp', '', 'mimo-v2.6-pro']);
  assert.equal(config.writing.llm.provider, 'xiaomi-coding-ams');
  assert.deepEqual(sandbox.readConfig().provider_keys, { 'xiaomi-coding': 'tp-1', 'xiaomi-coding-sgp': 'tp-1', 'xiaomi-coding-ams': 'tp-1' });
  const saved = sandbox.readConfig();
  getConfig();
  assert.deepEqual(sandbox.readConfig(), saved);

  sandbox.writeConfig({ provider_keys: { 'xiaomi-coding': 'tp-1' }, llm: at('cn'), aux_llm: at('sgp') });
  const mixed = getConfig();
  assert.deepEqual([mixed.llm.provider, mixed.llm.base_url, mixed.aux_llm.provider], ['xiaomi-coding', '', 'xiaomi-coding-sgp']);
  assert.deepEqual(sandbox.readConfig().provider_keys, { 'xiaomi-coding': 'tp-1', 'xiaomi-coding-sgp': 'tp-1' });

  // 已单独保存过地区 Key 时，迁移不覆盖它，也不动国内 Key
  sandbox.writeConfig({ provider_keys: { 'xiaomi-coding': 'tp-cn', 'xiaomi-coding-sgp': 'tp-sgp' }, llm: at('sgp') });
  getConfig();
  assert.deepEqual(sandbox.readConfig().provider_keys, { 'xiaomi-coding': 'tp-cn', 'xiaomi-coding-sgp': 'tp-sgp' });

  const proxy = { provider: 'xiaomi-coding', model: 'm', base_url: 'https://proxy.example/v1' };
  sandbox.writeConfig({ llm: proxy });
  assert.equal(getConfig().llm.base_url, proxy.base_url);
});

test('小米地区迁移不覆盖自定义端口、路径或查询参数', () => {
  for (const suffix of [':8443/v1', '/custom', '/v1?route=custom']) {
    const base_url = 'https://token-plan-sgp.xiaomimimo.com' + suffix;
    sandbox.writeConfig({ llm: { provider: 'xiaomi-coding', base_url }, provider_keys: { 'xiaomi-coding': 'test' } });
    const config = getConfig();
    assert.equal(config.llm.base_url, base_url);
    assert.equal(config.llm.provider, 'xiaomi-coding');
    assert.equal(config.provider_keys['xiaomi-coding-sgp'], undefined);
  }
});

test('对话和写作的行为配置分别保存', () => {
  fs.rmSync(sandbox.configPath, { force: true });
  updateConfig({
    long_term_index_budget: 6000,
    danmaku: { enabled: true, count: 4, speed: 'slow' },
    ui: { show_thinking: false },
    writing: {
      long_term_index_budget: 30000,
      danmaku: { enabled: false, count: 9, speed: 'fast' },
      ui: { show_thinking: true },
    },
  });
  const config = getConfig();
  assert.equal(config.long_term_index_budget, 6000);
  assert.equal(config.writing.long_term_index_budget, 30000);
  assert.equal(config.danmaku.count, 4);
  assert.equal(config.writing.danmaku.count, 9);
  assert.equal(config.ui.show_thinking, false);
  assert.equal(config.writing.ui.show_thinking, true);
});

test('updateConfig：非法预算值规范到默认值/null，合法值按范围钳制', () => {
  fs.rmSync(sandbox.configPath, { force: true });

  const config = updateConfig({
    short_term_token_budget: 'abc',
    long_term_index_budget: 1,
    state_injection_token_budget: 'abc',
    writing: { short_term_token_budget: 'abc' },
  });
  assert.equal(config.short_term_token_budget, 8000);
  assert.equal(config.long_term_index_budget, 2000);
  assert.equal(config.state_injection_token_budget, 3000);
  assert.equal(config.writing.short_term_token_budget, null);

  const clamped = updateConfig({
    short_term_token_budget: 999999,
    long_term_index_budget: 999999999,
    state_injection_token_budget: 999999,
    writing: { short_term_token_budget: 500 },
  });
  assert.equal(clamped.short_term_token_budget, 200000);
  assert.equal(clamped.long_term_index_budget, 500000);
  assert.equal(clamped.state_injection_token_budget, 50000);
  assert.equal(clamped.writing.short_term_token_budget, 1000);

  const lowClamped = updateConfig({ state_injection_token_budget: 1 });
  assert.equal(lowClamped.state_injection_token_budget, 500);

  const inherited = updateConfig({ writing: { short_term_token_budget: null } });
  assert.equal(inherited.writing.short_term_token_budget, null);
});

test('采样参数：对话与写作主模型保存时规整取值，副模型带这一组', () => {
  fs.rmSync(sandbox.configPath, { force: true });

  // 默认值：aux_llm 的 temperature / max_tokens 为 null，sampling 六个键全 null
  const defaults = getConfig();
  assert.equal(defaults.aux_llm.temperature, null);
  assert.equal(defaults.aux_llm.max_tokens, null);
  assert.deepEqual(defaults.aux_llm.sampling, {
    top_p: null, top_k: null, min_p: null, repetition_penalty: null, presence_penalty: null, frequency_penalty: null,
  });

  const config = updateConfig({
    aux_llm: { provider: 'openai', temperature: 1.5, max_tokens: 2048, sampling: { top_p: 1.5, top_k: '40.4', min_p: 'abc', unknown: 1 } },
    writing: { aux_llm: { sampling: { repetition_penalty: 1.1 } } },
  });
  assert.deepEqual(config.aux_llm.sampling, {
    top_p: 1, top_k: 40, min_p: null, repetition_penalty: null, presence_penalty: null, frequency_penalty: null,
  });
  assert.equal('unknown' in config.aux_llm.sampling, false);
  assert.equal(config.aux_llm.temperature, 1.5);
  assert.equal(config.aux_llm.max_tokens, 2048);
  assert.equal(config.writing.aux_llm.sampling.repetition_penalty, 1.1);

  // 钳制与 null 保留
  const clamped = updateConfig({ aux_llm: { temperature: 3, max_tokens: 999999999 } });
  assert.equal(clamped.aux_llm.temperature, 2);
  assert.equal(clamped.aux_llm.max_tokens, 200000);

  updateConfig({ aux_llm: { temperature: 0.9, max_tokens: 2048 } });
  const cleared = updateConfig({ aux_llm: { temperature: null, max_tokens: null } });
  assert.equal(cleared.aux_llm.temperature, null);
  assert.equal(cleared.aux_llm.max_tokens, null);

  const invalid = updateConfig({ aux_llm: { max_tokens: 'abc' } });
  assert.equal(invalid.aux_llm.max_tokens, null);
});

test('写作还没有自己的显示设置时继承顶层的思考 / token 消耗开关', () => {
  sandbox.writeConfig({
    ui: { theme: 'dark', show_token_usage: true, show_thinking: false },
    writing: { llm: { provider: 'writer' } },
  });

  const config = getConfig();
  assert.deepEqual(config.writing.ui, { show_thinking: false, auto_collapse_thinking: true, show_token_usage: true });
  assert.deepEqual(sandbox.readConfig().writing.ui, config.writing.ui);

  sandbox.writeConfig({ ui: { show_token_usage: true }, writing: { ui: { show_token_usage: false } } });
  assert.equal(getConfig().writing.ui.show_token_usage, false, '写作已有自己的设置时不覆盖');
});

test('读取旧配置时迁移共享密钥并持久化规范化结果', () => {
  sandbox.writeConfig({
    provider_keys: { shared: 'root-key' },
    llm: { provider: 'llm', api_key: 'llm-key', provider_keys: { llm_legacy: 'llm-secret' } },
    aux_llm: { provider: 'aux', api_key: 'aux-key' },
    log_prompt: true,
    logging: { mode: 'raw', max_preview_chars: '120.8', modules: [], llm_raw: { enabled: true } },
    ui: { theme: 'dark', font_size: 18 },
    writing: {
      llm: { provider: 'writer', api_key: 'writer-key', provider_models: { writer: 'writer-model' } },
      aux_llm: { provider: 'writer_aux', provider_keys: { writer_aux: 'writer-aux-key' } },
    },
    diary: { chat: { enabled: true } },
    assistant: { model_source: 'writing' },
    danmaku: false,
  });

  const config = getConfig();

  assert.deepEqual(config.provider_keys, {
    shared: 'root-key',
    llm: 'llm-key',
    llm_legacy: 'llm-secret',
    aux: 'aux-key',
    writer: 'writer-key',
    writer_aux: 'writer-aux-key',
  });
  assert.equal(config.llm.api_key, undefined);
  assert.equal(config.llm.provider_keys, undefined);
  assert.deepEqual(config.logging.modules, {});
  assert.equal(config.logging.mode, 'raw');
  assert.equal(config.logging.max_preview_chars, 120);
  assert.equal(config.logging.prompt.enabled, true);
  assert.equal(config.logging.llm_raw.enabled, true);
  assert.deepEqual(config.ui, {
    theme: 'nocturne',
    motion: 'liquid',
    font_size: 18,
    custom_css: '',
    show_thinking: true,
    auto_collapse_thinking: true,
    show_token_usage: false,
  });
  assert.equal(config.writing.llm.model, '');
  assert.deepEqual(config.writing.llm.provider_models, { writer: 'writer-model' });
  assert.deepEqual(config.diary, {
    chat: { enabled: true, date_mode: 'virtual' },
    writing: { enabled: false, date_mode: 'virtual' },
  });
  assert.deepEqual(config.danmaku, { enabled: false, count: 5, speed: 'normal' });
  assert.equal('table_memory_row_limits' in config, false);
  assert.deepEqual(sandbox.readConfig(), config);
});

test('旧配置含废弃键时，迁移后全部消失并持久化', () => {
  sandbox.writeConfig({
    memory_recall_max_sessions: 2,
    context_compress_rounds: 7,
    context_history_rounds: 10,
    long_term_memory_enabled: true,
    embedding: { provider: 'openai', model: 'text-embedding-3-small' },
    table_memory_enabled: true,
    table_memory_row_limits: { relations: 6 },
    writing: {
      memory_recall_max_sessions: 8,
      context_history_rounds: 5,
      long_term_memory_enabled: true,
      saved_nearby_recall_enabled: true,
      table_memory_enabled: true,
      table_memory_row_limits: { relations: 6 },
    },
  });

  const config = getConfig();

  assert.equal('memory_recall_max_sessions' in config, false);
  assert.equal('memory_recall_max_sessions' in config.writing, false);
  assert.equal('context_compress_rounds' in config, false);
  assert.equal('context_history_rounds' in config, false);
  assert.equal('long_term_memory_enabled' in config, false);
  assert.equal('embedding' in config, false);
  assert.equal('table_memory_enabled' in config, false);
  assert.equal('table_memory_row_limits' in config, false);
  assert.equal('context_history_rounds' in config.writing, false);
  assert.equal('long_term_memory_enabled' in config.writing, false);
  assert.equal('saved_nearby_recall_enabled' in config.writing, false);
  assert.equal('table_memory_enabled' in config.writing, false);
  assert.equal('table_memory_row_limits' in config.writing, false);
  assert.deepEqual(sandbox.readConfig(), config);
});

test('不含废弃键的配置在再次读取时不会被重写', () => {
  fs.rmSync(sandbox.configPath, { force: true });
  getConfig();
  const mtimeBefore = fs.statSync(sandbox.configPath).mtimeMs;

  getConfig();
  const mtimeAfter = fs.statSync(sandbox.configPath).mtimeMs;
  assert.equal(mtimeAfter, mtimeBefore);
});

test('已下线的 openai_compatible：section 回到该组默认服务商，共享 key 删除', () => {
  sandbox.writeConfig({
    provider_keys: { openai_compatible: 'compat-key', openai: 'openai-key' },
    llm: { provider: 'openai_compatible', base_url: 'https://compat.example/v1', model: 'compat-model', thinking_level: 'high' },
    aux_llm: { provider: 'openai_compatible', model: 'compat-aux' },
  });
  const config = getConfig();
  assert.equal('openai_compatible' in config.provider_keys, false);
  assert.equal(config.provider_keys.openai, 'openai-key');
  assert.deepEqual(
    [config.llm.provider, config.llm.base_url, config.llm.model, config.llm.thinking_level],
    ['openai', '', '', null],
  );
  assert.deepEqual([config.aux_llm.provider, config.aux_llm.model], [null, null]);
  assert.deepEqual(sandbox.readConfig(), config);
});

test('updateConfig 拒绝未知服务商，配置保持不变', () => {
  fs.rmSync(sandbox.configPath, { force: true });
  const before = getConfig();
  assert.throws(() => updateConfig({ writing: { aux_llm: { provider: 'nope' } } }), /不支持的 provider: nope/);
  assert.deepEqual(getConfig(), before);
  updateConfig({ aux_llm: { provider: null }, writing: { llm: { provider: 'lmstudio' } } });
  assert.equal(getConfig().writing.llm.provider, 'lmstudio');
});

test('配置文件未变时直接复用已解析的配置，文件被外部改动后重新读取', () => {
  fs.rmSync(sandbox.configPath, { force: true });
  updateConfig({ ui: { theme: 'phosphor' } });
  const externallyEdited = { ...sandbox.readConfig(), ui: { theme: 'nocturne' } };

  const readFileSync = mock.method(fs, 'readFileSync');
  try {
    getConfig();
    getConfig();
    assert.equal(getConfig().ui.theme, 'phosphor');
    assert.equal(readFileSync.mock.callCount(), 0);

    sandbox.writeConfig(externallyEdited);
    assert.equal(getConfig().ui.theme, 'nocturne');
    assert.equal(readFileSync.mock.calls.filter((call) => call.arguments[0] === sandbox.configPath).length, 1);
  } finally {
    readFileSync.mock.restore();
  }
});
