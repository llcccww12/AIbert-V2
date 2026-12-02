import { BRAND_NAME } from '@aibert/maker-shared/branding';
import { getAlbertAccountScope, getAlbertAuthorization, hasAlbertAuthorization } from './albertLogin.js';
import { ServerApiError, serverApiFetch, type ApiFetchOptions } from './serverApiClient.desktop.js';

export async function getAlbertApiSession() {
  const scope = getAlbertAccountScope();
  const grant = await getAlbertAuthorization();
  if (!scope || !grant) throw unavailable();
  const assertCurrent = () => {
    if (scope !== getAlbertAccountScope() || !hasAlbertAuthorization()) throw unavailable();
  };
  assertCurrent();
  return {
    origin: grant.origin,
    assertCurrent,
    authorize(headers?: HeadersInit) {
      assertCurrent();
      const authenticated = new Headers(headers);
      authenticated.set('Authorization', `Bearer ${grant.accessToken}`);
      return authenticated;
    },
    async json<T>(path: string, options: Omit<ApiFetchOptions, 'baseUrl' | 'token'>): Promise<T> {
      const result = await serverApiFetch<T>(path, {
        ...options,
        baseUrl: grant.origin,
        token: grant.accessToken,
        redirect: 'error',
        skipAutoRefresh: true,
        skipSessionInvalidation: true,
        beforeHop: assertCurrent,
      });
      assertCurrent();
      return result;
    },
  };
}

function unavailable() {
  return new ServerApiError('UNAUTHORIZED', 401, `请先登录 ${BRAND_NAME}`);
}
