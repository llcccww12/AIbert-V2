import type * as AlbertLogin from '../../main/albertLogin.js';
import { TEST_CLIENT_ENDPOINTS } from './clientEndpointsFixture.js';

export const TEST_ALBERT_ORIGIN = TEST_CLIENT_ENDPOINTS.pluginApiBaseUrl;
export const TEST_ALBERT_ACCESS_TOKEN = 'unit-test-albert-token';

type AlbertLoginExports = Pick<typeof AlbertLogin,
  'hasAlbertAuthorization' | 'getAlbertAccountScope' | 'getAlbertAuthorization'>;

export function createAlbertLoginStub(
  getScope: () => string | null,
  getOrigin: () => string = () => TEST_ALBERT_ORIGIN,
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
