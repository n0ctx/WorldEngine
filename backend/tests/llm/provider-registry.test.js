import test from 'node:test';
import assert from 'node:assert/strict';
import { PROVIDERS, getProvider } from '../../../shared/providers.mjs';
import { getSupportedSamplingParams } from '../../../shared/sampling-params.mjs';
import { getThinkingOptions } from '../../../shared/thinking-levels.mjs';
import { getPromptCacheStrategy } from '../../llm/providers/_shared/cache-usage.js';
import { getBaseUrl } from '../../llm/providers/_shared/base-urls.js';
import { isSupportedProvider } from '../../llm/providers/supported.js';
import { supportsPrefill } from '../../app/turn/continuation-messages.js';
import { fetchModels } from '../../services/model-catalog.js';

test('注册表每个身份唯一且有适配器，地区独立寻址但继承同一套餐的能力', async () => {
  for (const item of PROVIDERS) {
    const { id, family, baseUrl, adapter } = item;
    assert.equal(getProvider(id), item);
    assert.equal(isSupportedProvider(id), true, id);
    assert.equal(getBaseUrl({ provider: id }), baseUrl);
    if (family === id) continue;
    const parent = getProvider(family);
    assert.notEqual(baseUrl, parent.baseUrl);
    assert.equal(adapter, parent.adapter);
    assert.deepEqual(getThinkingOptions(id), getThinkingOptions(family));
    assert.deepEqual(getSupportedSamplingParams(id), getSupportedSamplingParams(family));
    assert.equal(getPromptCacheStrategy(id), getPromptCacheStrategy(family));
    assert.equal(supportsPrefill(id), supportsPrefill(family));
    assert.deepEqual(await fetchModels(id, ''), await fetchModels(family, ''));
  }
  assert.equal(isSupportedProvider('constructor'), false);
});
