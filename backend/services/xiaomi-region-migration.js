/**
 * xiaomi-region-migration.js — 小米 Coding Plan 地区配置迁移
 *
 * 原来靠填接口地址区分地区，现在每个地区是单独的服务商。官方地区地址换成对应服务商，自定义代理地址不动。
 */

import { PROVIDERS } from '../../shared/providers.mjs';

const regions = PROVIDERS.filter(({ family }) => family === 'xiaomi-coding');
function officialRegion(value) {
  if (!URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return undefined;
  const path = url.pathname.replace(/\/+$/, '');
  return regions.find(({ baseUrl }) => {
    const official = new URL(baseUrl);
    return official.host === url.host && (!path || path === official.pathname);
  });
}

/**
 * 就地迁移一个模型配置段，返回是否有改动。
 * Key 只复制不删除：导入旧设置时，原服务商下可能是另一个地区仍在用的 Key。
 */
export function migrateXiaomiRegion(section, providerKeys, emptyBaseUrl) {
  if (section?.provider !== 'xiaomi-coding') return false;
  const provider = officialRegion(section.base_url)?.id;
  if (!provider) return false;
  section.provider = provider;
  section.base_url = emptyBaseUrl;
  if (section.model) section.provider_models = { ...section.provider_models, [provider]: section.model };
  if (providerKeys['xiaomi-coding']) providerKeys[provider] ||= providerKeys['xiaomi-coding'];
  return true;
}
