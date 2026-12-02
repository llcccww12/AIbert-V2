import { AIBERT_BRAND_IDENTITY, BRAND_IDENTITY } from '@aibert/maker-shared/brand-identity';
import { getClientEndpoint } from '../clientEndpointsService.js';

export const privatePluginMarket = BRAND_IDENTITY === AIBERT_BRAND_IDENTITY;
let privateServerRoot: () => string = () => '';

export function configurePrivatePluginMarket(getServerRoot: () => string): void {
  privateServerRoot = getServerRoot;
}

/** Keep the private grant and server address out of upstream publisher and usage clients. */
export function getPluginMarketBaseUrl(): string {
  return privatePluginMarket ? privateServerRoot() : getClientEndpoint('pluginApiBaseUrl');
}
