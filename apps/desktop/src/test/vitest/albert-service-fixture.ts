import type { getClientEndpoint } from '../../main/clientEndpointsService.js';
import type * as AlbertLogin from '../../main/albertLogin.js';
import { TEST_CLIENT_ENDPOINTS } from './clientEndpointsFixture.js';

export const TEST_ALBERT_ORIGIN = TEST_CLIENT_ENDPOINTS.pluginApiBaseUrl;
export const TEST_ALBERT_ACCESS_TOKEN = 'unit-test-albert-token';

export function createMarketEndpointMock(getPluginRoot: () => string) {
  return {
    getClientEndpoint: ((key) => {
      if (key === 'pluginApiBaseUrl') return getPluginRoot();
      if (key === 'cindySkillHubApiBaseUrl') return TEST_CLIENT_ENDPOINTS.cindySkillHubApiBaseUrl;
      throw new Error(`Unexpected market test endpoint: ${key}`);
    }) satisfies typeof getClientEndpoint,
  };
}

type AlbertLoginExports = Pick<typeof AlbertLogin,
  'hasAlbertAuthorization' | 'getAlbertAccountScope' | 'getAlbertAuthorization'>;

export function createAlbertLoginStub(
  getScope: () => string | null,
  getOrigin: () => string,
): AlbertLoginExports {
  return {
    hasAlbertAuthorization: () => Boolean(getScope()),
    getAlbertAccountScope: getScope,
    getAlbertAuthorization: async () => {
      const origin = getOrigin();
      return origin && getScope() ? { origin, accessToken: TEST_ALBERT_ACCESS_TOKEN } : null;
    },
  };
}
