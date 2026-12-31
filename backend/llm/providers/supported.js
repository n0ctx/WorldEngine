import { isLocalProvider } from '../../../shared/providers.mjs';
import { isCloudProvider } from './cloud-router.js';

export { isLocalProvider };

export function isSupportedProvider(provider) {
  return provider === 'mock' || isLocalProvider(provider) || isCloudProvider(provider);
}
