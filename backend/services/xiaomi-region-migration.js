/**
 * xiaomi-region-migration.js — 小米 Coding Plan 地区配置迁移
 *
 * 原来靠填接口地址区分地区，现在每个地区是单独的服务商。官方地区地址换成对应服务商，自定义代理地址不动。
 */

const REGION_PROVIDERS = { cn: 'xiaomi-coding', sgp: 'xiaomi-coding-sgp', ams: 'xiaomi-coding-ams' };
const REGION_URL = /^https?:\/\/token-plan-(cn|sgp|ams)\.xiaomimimo\.com(?=[:/]|$)/i;

/**
 * 就地迁移一个模型配置段，返回是否有改动。
 * Key 只复制不删除：导入旧设置时，原服务商下可能是另一个地区仍在用的 Key。
 */
export function migrateXiaomiRegion(section, providerKeys, emptyBaseUrl) {
  if (section?.provider !== 'xiaomi-coding') return false;
  const region = REGION_URL.exec(section.base_url ?? '')?.[1].toLowerCase();
  if (!region) return false;
  const provider = REGION_PROVIDERS[region];
  section.provider = provider;
  section.base_url = emptyBaseUrl;
  if (section.model) section.provider_models = { ...section.provider_models, [provider]: section.model };
  if (providerKeys['xiaomi-coding']) providerKeys[provider] ||= providerKeys['xiaomi-coding'];
  return true;
}
