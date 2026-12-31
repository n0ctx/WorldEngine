import test, { after } from 'node:test';
import assert from 'node:assert/strict';

import { createRouteTestContext } from '../helpers/http.js';

const ctx = createRouteTestContext('config-route-suite', {
  provider_keys: { mock: 'secret-key', openai: 'embed-secret' },
  llm: { provider: 'mock', model: 'mock-model' },
});

after(() => ctx.close());

test('写作分章和翻页只存正整数，清空或无效时继承，旧文件读取同样生效', async () => {
  const before = ctx.sandbox.readConfig();
  try {
    const readSizes = async () => {
      const { writing } = await (await ctx.request('/api/config')).json();
      return [writing.chapter_turn_size, writing.page_turn_size];
    };
    const sizes = (value) => ({ chapter_turn_size: value, page_turn_size: value });
    ctx.sandbox.writeConfig({ ...before, writing: { ...before.writing, ...sizes(0.5) } });
    assert.deepEqual(await readSizes(), [1, 1]);
    const invalid = { toString: 'x' };
    ctx.sandbox.writeConfig({ ...before, writing: { ...before.writing, ...sizes(invalid) } });
    assert.deepEqual(await readSizes(), [null, null]);
    for (const [value, expected] of [
      [0.5, 1], [-3, 1], [4.9, 4], ['abc', null], [3, 3], [null, null], ['', null], ['  ', null], [invalid, null],
    ]) {
      const response = await ctx.request('/api/config', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ writing: sizes(value) }),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await readSizes(), [expected, expected]);
      const { writing } = ctx.sandbox.readConfig();
      assert.deepEqual([writing.chapter_turn_size, writing.page_turn_size], [expected, expected]);
    }
  } finally {
    ctx.sandbox.writeConfig(before);
  }
});

test('GET /api/config 会隐藏真实 provider_keys 并暴露 has_key', async () => {

  const res = await ctx.request('/api/config');
  assert.equal(res.status, 200);
  const data = await res.json();

  assert.equal(data.llm.has_key, true);
  assert.equal(data.provider_keys.mock, true);
  assert.equal(data.provider_keys.openai, true);
});

test('PUT /api/config 在 provider 切换时恢复 provider_models 中缓存的 model', async () => {
  ctx.sandbox.writeConfig({
    ...ctx.sandbox.readConfig(),
    provider_keys: {},
    llm: {
      provider: 'openai',
      provider_models: { ollama: 'llama3.2' },
      model: 'gpt-4o-mini',
      base_url: '',
      max_tokens: 256,
      temperature: 0.6,
      thinking_level: null,
    },
  });

  const res = await ctx.request('/api/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ llm: { provider: 'ollama', base_url: 'http://127.0.0.1:11434' } }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();

  assert.equal(data.llm.provider, 'ollama');
  assert.equal(data.llm.model, 'llama3.2');
  assert.equal(data.provider_keys.ollama, undefined);

  const saved = ctx.sandbox.readConfig();
  assert.equal(saved.llm.provider_models.openai, 'gpt-4o-mini');
});

test('PUT /api/config/provider-key 写入指定 provider 的 key 到顶层共享池', async () => {
  ctx.sandbox.writeConfig({
    ...ctx.sandbox.readConfig(),
    provider_keys: {},
    llm: {
      ...ctx.sandbox.readConfig().llm,
      provider: 'mock',
    },
  });

  let res = await ctx.request('/api/config/provider-key', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'mock', api_key: 'llm-key' }),
  });
  assert.equal(res.status, 200);

  res = await ctx.request('/api/config/provider-key', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'openai', api_key: 'embed-key' }),
  });
  assert.equal(res.status, 200);

  const saved = ctx.sandbox.readConfig();
  assert.equal(saved.provider_keys.mock, 'llm-key');
  assert.equal(saved.provider_keys.openai, 'embed-key');
  assert.equal(saved.llm.provider_keys, undefined);
});

test('GET /api/config/models 对 coding plan provider 返回静态模型列表', async () => {
  ctx.sandbox.writeConfig({
    ...ctx.sandbox.readConfig(),
    provider_keys: {},
    llm: {
      ...ctx.sandbox.readConfig().llm,
      provider: 'minimax-coding',
      model: '',
      base_url: '',
    },
  });

  const res = await ctx.request('/api/config/models');
  assert.equal(res.status, 200);
  const data = await res.json();

  assert.ok(data.models.some((m) => m.id === 'MiniMax-M4'));
  assert.ok(data.models.some((m) => m.id === 'DeepSeek-Flash'));
  assert.ok(data.models.some((m) => m.id === 'MiniMax-M3'));
  assert.ok(data.models.some((m) => m.id === 'MiniMax-M2.7'));
  assert.ok(data.models.some((m) => m.id === 'MiniMax-M2'));
});

test('GET /api/config/models 对 kimi-coding 优先动态拉取模型列表', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (target.startsWith('http://127.0.0.1:')) return originalFetch(url, init);
    if (target === 'https://api.kimi.com/coding/v1/models') {
      return new Response(JSON.stringify({
        data: [{ id: 'k3' }, { id: 'kimi-for-coding' }, { id: 'kimi-for-coding-highspeed' }],
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };

  ctx.sandbox.writeConfig({
    ...ctx.sandbox.readConfig(),
    provider_keys: { 'kimi-coding': 'test-key' },
    llm: {
      ...ctx.sandbox.readConfig().llm,
      provider: 'kimi-coding',
      model: '',
      base_url: '',
    },
  });

  try {
    const res = await ctx.request('/api/config/models');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(data.models.map((m) => m.id), ['k3', 'kimi-for-coding', 'kimi-for-coding-highspeed']);
    } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GET /api/config/models 对 kimi-coding 动态拉取失败时回退静态模型列表', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (target.startsWith('http://127.0.0.1:')) return originalFetch(url, init);
    if (target === 'https://api.kimi.com/coding/v1/models') {
      return new Response(JSON.stringify({ error: { message: 'Invalid Authentication' } }), { status: 401 });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };

  ctx.sandbox.writeConfig({
    ...ctx.sandbox.readConfig(),
    provider_keys: { 'kimi-coding': 'bad-key' },
    llm: {
      ...ctx.sandbox.readConfig().llm,
      provider: 'kimi-coding',
      model: '',
      base_url: '',
    },
  });

  try {
    const res = await ctx.request('/api/config/models');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(data.models.map((m) => m.id), ['k3', 'k3-256k', 'kimi-for-coding', 'kimi-for-coding-highspeed']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

for (const [provider, host] of [['minimax-coding', 'api.minimax.cn'], ['minimax-coding-intl', 'api.minimax.io']]) test(`GET /api/config/models 对 ${provider} 有 Key 时按 Anthropic 协议动态拉取模型列表`, async () => {
  const originalFetch = globalThis.fetch;
  let sentKey = null;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (target.startsWith('http://127.0.0.1:')) return originalFetch(url, init);
    if (target === `https://${host}/anthropic/v1/models`) {
      sentKey = init?.headers?.['x-api-key'];
      return new Response(JSON.stringify({
        data: [{ id: 'MiniMax-M3', type: 'model' }, { id: 'MiniMax-M2.7', type: 'model' }],
        has_more: false,
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };

  ctx.sandbox.writeConfig({
    ...ctx.sandbox.readConfig(),
    provider_keys: { [provider]: 'sk-cp-test' },
    llm: {
      ...ctx.sandbox.readConfig().llm,
      provider,
      model: '',
      base_url: '',
    },
  });

  try {
    const res = await ctx.request('/api/config/models');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(sentKey, 'sk-cp-test');
    assert.deepEqual(data.models.map((m) => m.id), ['MiniMax-M3', 'MiniMax-M2.7']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GET /api/config/models 对 xiaomi 无 Key 时返回静态模型列表，不发请求', async () => {
  ctx.sandbox.writeConfig({
    ...ctx.sandbox.readConfig(),
    provider_keys: {},
    llm: {
      ...ctx.sandbox.readConfig().llm,
      provider: 'xiaomi',
      model: '',
      base_url: 'https://api.example.com/v1',
    },
  });

  const res = await ctx.request('/api/config/models');
  assert.equal(res.status, 200);
  const data = await res.json();

  assert.ok(data.models.some((m) => m.id === 'mimo-v2.6-pro'));
  assert.ok(data.models.some((m) => m.id === 'mimo-v2.6-pro-ultraspeed'));
});

for (const region of ['sgp', 'ams']) test(`GET /api/config/models 对 xiaomi-coding-${region} 从对应地区动态拉取模型列表`, async () => {
  const originalFetch = globalThis.fetch;
  let sentAuth = null;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (target.startsWith('http://127.0.0.1:')) return originalFetch(url, init);
    if (target === `https://token-plan-${region}.xiaomimimo.com/v1/models`) {
      sentAuth = init?.headers?.Authorization;
      return new Response(JSON.stringify({
        object: 'list',
        data: [{ id: 'mimo-v2.6-pro', object: 'model' }, { id: 'mimo-v2.6-flash', object: 'model' }],
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };

  ctx.sandbox.writeConfig({
    ...ctx.sandbox.readConfig(),
    provider_keys: { [`xiaomi-coding-${region}`]: 'tp-test' },
    llm: {
      ...ctx.sandbox.readConfig().llm,
      provider: `xiaomi-coding-${region}`,
      model: '',
      base_url: '',
    },
  });

  try {
    const res = await ctx.request('/api/config/models');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(sentAuth, 'Bearer tp-test');
    assert.deepEqual(data.models.map((m) => m.id), ['mimo-v2.6-pro', 'mimo-v2.6-flash']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GET /api/config/models 对 xiaomi-coding 动态拉取失败时回退静态模型列表', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (target.startsWith('http://127.0.0.1:')) return originalFetch(url, init);
    if (target === 'https://token-plan-cn.xiaomimimo.com/v1/models') {
      return new Response(JSON.stringify({ error: { message: 'Invalid API Key' } }), { status: 401 });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };

  ctx.sandbox.writeConfig({
    ...ctx.sandbox.readConfig(),
    provider_keys: { 'xiaomi-coding': 'bad-key' },
    llm: {
      ...ctx.sandbox.readConfig().llm,
      provider: 'xiaomi-coding',
      model: '',
      base_url: '',
    },
  });

  try {
    const res = await ctx.request('/api/config/models');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(data.models.map((m) => m.id), ['mimo-v2.6-pro', 'mimo-v2.6-flash']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GET /api/config/test-connection 会识别 openai-compatible 的 200 + error JSON 鉴权失败', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('http://127.0.0.1:')) return originalFetch(url, init);
    return new Response(JSON.stringify({
      error: { message: 'The API Key appears to be invalid or may have expired.' },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  ctx.sandbox.writeConfig({
    ...ctx.sandbox.readConfig(),
    provider_keys: { 'glm-coding': 'test-key' },
    llm: {
      ...ctx.sandbox.readConfig().llm,
      provider: 'glm-coding',
      model: 'GLM-4.7',
      base_url: '',
    },
  });

  try {
    const res = await ctx.request('/api/config/test-connection');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.success, false);
    assert.match(data.error, /invalid|expired/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GET /api/config/writing/test-connection 用写作主模型的 provider 与密钥，而不是对话主模型', async () => {
  const originalFetch = globalThis.fetch;
  const outbound = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('http://127.0.0.1:')) return originalFetch(url, init);
    outbound.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') });
    return new Response(JSON.stringify({ error: { message: 'The API Key appears to be invalid.' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const current = ctx.sandbox.readConfig();
  ctx.sandbox.writeConfig({
    ...current,
    provider_keys: { mock: 'secret-key', 'glm-coding': 'writing-key' },
    llm: { ...current.llm, provider: 'mock', model: 'mock-model', base_url: '' },
    writing: { ...current.writing, llm: { ...current.writing?.llm, provider: 'glm-coding', model: 'GLM-4.7', base_url: '' } },
  });

  try {
    const res = await ctx.request('/api/config/writing/test-connection');
    const data = await res.json();
    assert.equal(data.success, false);
    assert.match(data.error, /invalid/i);
    assert.ok(outbound.length > 0);
    assert.ok(outbound.every((call) => call.url.startsWith('https://api.z.ai/api/coding/paas/v4')));
    assert.ok(outbound.every((call) => call.auth === 'Bearer writing-key'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GET /api/config/models 会为 Gemini 模型列表合并动态价格', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (target.startsWith('http://127.0.0.1:')) return originalFetch(url, init);
    if (target === 'https://ai.google.dev/gemini-api/docs/pricing?hl=en') {
      return new Response([
        'gemini-2.5-pro Standard Input price $1.25 Output price (including thinking tokens) $10.00 Context caching price $0.125 gemini-2.5-flash',
        'gemini-2.5-flash Standard Input price $0.30 Output price (including thinking tokens) $2.50 Context caching price $0.03 gemini-2.5-flash-lite',
        'gemini-2.5-flash-lite Standard Input price $0.10 Output price (including thinking tokens) $0.40 Context caching price $0.01 gemini-2.5-flash-lite-preview-09-2025',
        'gemini-2.5-flash-lite-preview-09-2025 Standard Input price $0.10 Output price (including thinking tokens) $0.40 Context caching price $0.01 gemini-2.5-flash-native-audio-preview-12-2025',
        'gemini-2.0-flash Standard Input price $0.10 Output price (including thinking tokens) $0.40 Context caching price $0.025 gemini-2.0-flash-lite',
        'gemini-2.0-flash-lite Standard Input price $0.075 Output price (including thinking tokens) $0.30 Context caching price Not available Imagen 4',
      ].join(' '), {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    if (target === 'https://generativelanguage.googleapis.com/v1beta/models') {
      assert.equal(init.headers['x-goog-api-key'], 'test-key');
      return new Response(JSON.stringify({
        models: [
          { name: 'models/gemini-2.5-flash' },
          { name: 'models/gemini-2.5-flash-lite-preview-09-2025' },
        ],
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };

  ctx.sandbox.writeConfig({
    ...ctx.sandbox.readConfig(),
    provider_keys: { gemini: 'test-key' },
    llm: {
      ...ctx.sandbox.readConfig().llm,
      provider: 'gemini',
      model: '',
      base_url: '',
    },
  });

  try {
    const res = await ctx.request('/api/config/models');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(data.models, [
      { id: 'gemini-2.5-flash', inputPrice: 0.3, outputPrice: 2.5, cacheReadPrice: 0.03 },
      { id: 'gemini-2.5-flash-lite-preview-09-2025', inputPrice: 0.1, outputPrice: 0.4, cacheReadPrice: 0.01 },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GET /api/config/models 会为 DeepSeek 模型列表合并动态价格', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (target.startsWith('http://127.0.0.1:')) return originalFetch(url, init);
    if (target === 'https://api-docs.deepseek.com/quick_start/pricing/') {
      return new Response(
        '1M INPUT TOKENS (CACHE HIT) OFF-PEAK $0.003 $0.022 PEAK $0.006 $0.044 1M INPUT TOKENS (CACHE MISS) OFF-PEAK $0.15 $0.66 PEAK $0.3 $1.32 1M OUTPUT TOKENS OFF-PEAK $0.6 $1.98 PEAK $1.2 $3.96',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
      );
    }
    if (target === 'https://api.deepseek.com/models') {
      return new Response(JSON.stringify({
        data: [
          { id: 'deepseek-flash' },
          { id: 'deepseek-v4-pro' },
        ],
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };

  ctx.sandbox.writeConfig({
    ...ctx.sandbox.readConfig(),
    provider_keys: { deepseek: 'test-key' },
    llm: {
      ...ctx.sandbox.readConfig().llm,
      provider: 'deepseek',
      model: '',
      base_url: '',
    },
  });

  try {
    const res = await ctx.request('/api/config/models');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(data.models, [
      { id: 'deepseek-flash', inputPrice: 0.15, outputPrice: 0.6, cacheReadPrice: 0.003 },
      { id: 'deepseek-v4-pro', inputPrice: 0.66, outputPrice: 1.98, cacheReadPrice: 0.022 },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GET /api/config 会为当前 Grok 模型返回动态价格', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (target.startsWith('http://127.0.0.1:')) return originalFetch(url, init);
    if (target === 'https://docs.x.ai/developers/pricing') {
      return new Response(
        'grok-4.3 1M $1.25 $0.20 $2.50 grok-4.20-multi-agent-0309 2M $1.25 $0.20 $2.50 grok-4-1-fast-reasoning 2M $0.20 $0.05 $0.50',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
      );
    }
    throw new Error(`unexpected fetch: ${target}`);
  };

  ctx.sandbox.writeConfig({
    ...ctx.sandbox.readConfig(),
    provider_keys: { grok: 'test-key' },
    llm: {
      ...ctx.sandbox.readConfig().llm,
      provider: 'grok',
      model: 'grok-4.3',
      base_url: '',
    },
  });

  try {
    const res = await ctx.request('/api/config');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(data.llm.model_pricing, {
      inputPrice: 1.25,
      outputPrice: 2.5,
      cacheWritePrice: null,
      cacheReadPrice: 0.2,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GET /api/config/models 会为 Kimi 模型列表合并动态价格', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (target.startsWith('http://127.0.0.1:')) return originalFetch(url, init);
    if (target === 'https://platform.kimi.com/docs/pricing/chat.md') {
      return new Response([
        '["kimi-k3", "1M tokens", "¥20.00", "¥40.00", "¥2.00", "¥20.00", "¥100.00", "1,048,576 tokens"],',
        '["kimi-k2.6", "1M tokens", "¥1.10", "¥6.50", "¥27.00", "262,144 tokens"],',
      ].join('\n'), { status: 200, headers: { 'Content-Type': 'text/markdown; charset=utf-8' } });
    }
    if (target === 'https://api.moonshot.cn/v1/models') {
      return new Response(JSON.stringify({
        data: [
          { id: 'kimi-k3' },
          { id: 'kimi-k2.6' },
        ],
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };

  ctx.sandbox.writeConfig({
    ...ctx.sandbox.readConfig(),
    provider_keys: { kimi: 'test-key' },
    llm: {
      ...ctx.sandbox.readConfig().llm,
      provider: 'kimi',
      model: '',
      base_url: '',
    },
  });

  try {
    const res = await ctx.request('/api/config/models');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(data.models, [
      { id: 'kimi-k3', inputPrice: 20, outputPrice: 100, cacheReadPrice: 2, cacheWritePrice: 20 },
      { id: 'kimi-k2.6', inputPrice: 6.5, outputPrice: 27, cacheReadPrice: 1.1 },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GET /api/config/models 会为 Qwen 模型列表合并动态价格', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (target.startsWith('http://127.0.0.1:')) return originalFetch(url, init);
    if (target === 'https://help.aliyun.com/zh/model-studio/model-pricing') {
      return new Response([
        'qwen-turbo 当前能力等同于 qwen-turbo-2025-04-28 Batch 调用 半价 非思考和思考模式 0.3 元 0.6 元 3 元',
        'qwen-plus 当前能力等同于 qwen-plus-2025-12-01 Batch 调用 半价 0<Token≤128K 0.8 元 2 元 8 元 128K<Token≤256K 2.4 元 20 元 24 元',
        'qwen-max 当前能力等同于 qwen-max-2024-09-19 Batch 调用 半价 仅非思考模式 无阶梯计价 2.4 元 9.6 元',
        'qwen3-coder-plus 当前能力等同于 qwen3-coder-plus-2025-09-23 上下文缓存 享有折扣 0<Token≤32K 4 元 16 元',
      ].join(' '), {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    if (target === 'https://dashscope.aliyuncs.com/compatible-mode/v1/models') {
      return new Response(JSON.stringify({
        data: [
          { id: 'qwen-turbo-2025-07-15' },
          { id: 'qwen-plus' },
          { id: 'qwen-max-latest' },
          { id: 'qwen3-coder-plus-2025-09-23' },
        ],
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };

  ctx.sandbox.writeConfig({
    ...ctx.sandbox.readConfig(),
    provider_keys: { qwen: 'test-key' },
    llm: {
      ...ctx.sandbox.readConfig().llm,
      provider: 'qwen',
      model: '',
      base_url: '',
    },
  });

  try {
    const res = await ctx.request('/api/config/models');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(data.models, [
      { id: 'qwen-turbo-2025-07-15', inputPrice: 0.3, outputPrice: 0.6 },
      { id: 'qwen-plus', inputPrice: 0.8, outputPrice: 2 },
      { id: 'qwen-max-latest', inputPrice: 2.4, outputPrice: 9.6 },
      { id: 'qwen3-coder-plus-2025-09-23', inputPrice: 4, outputPrice: 16 },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GET /api/config/models 会为 SiliconFlow 模型列表合并动态价格', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (target.startsWith('http://127.0.0.1:')) return originalFetch(url, init);
    if (target === 'https://www.siliconflow.cn/pricing') {
      return new Response(
        'MiniMax-M2 MiniMaxAI/MiniMax-M2 ¥ 2.10 ¥ 8.40 ¥ 0.21 Qwen3-235B-A22B-Thinking-2507 Qwen/Qwen3-235B-A22B-Thinking-2507 ¥ 2.50 ¥ 10.00 -',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
      );
    }
    if (target === 'https://api.siliconflow.cn/v1/models') {
      return new Response(JSON.stringify({
        data: [
          { id: 'MiniMaxAI/MiniMax-M2' },
          { id: 'Qwen/Qwen3-235B-A22B' },
        ],
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };

  ctx.sandbox.writeConfig({
    ...ctx.sandbox.readConfig(),
    provider_keys: { siliconflow: 'test-key' },
    llm: {
      ...ctx.sandbox.readConfig().llm,
      provider: 'siliconflow',
      model: '',
      base_url: '',
    },
  });

  try {
    const res = await ctx.request('/api/config/models');
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(data.models, [
      { id: 'MiniMaxAI/MiniMax-M2', inputPrice: 2.1, outputPrice: 8.4, cacheReadPrice: 0.21 },
      { id: 'Qwen/Qwen3-235B-A22B', inputPrice: 2.5, outputPrice: 10 },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
