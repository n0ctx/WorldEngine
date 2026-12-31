import { DEFAULT_BASE_URLS, PROVIDERS } from '../../../../shared/providers.mjs';

export { DEFAULT_BASE_URLS };
export const OPENAI_COMPATIBLE = new Set(PROVIDERS.filter((item) => item.adapter === 'openai-compatible').map(({ id }) => id));

export function getBaseUrl(config) {
  return (config.base_url || DEFAULT_BASE_URLS[config.provider] || '').replace(/\/+$/, '');
}
