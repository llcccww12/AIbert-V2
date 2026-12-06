import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  allowsAlbertPersonalSubscriptions,
  refreshAlbertPersonalSubscriptionPolicy,
} from '../albertSubscriptionPolicy.js';
import type { AlbertWorkspace } from '../albertWorkspace.js';

const auth = vi.hoisted(() => ({
  scope: 'scope-a',
  access: vi.fn(async () => ({ origin: 'https://enterprise.example', accessToken: 'synthetic-token' })),
  workspace: null as AlbertWorkspace | null,
}));

vi.mock('../albertLogin.js', () => ({
  getAlbertAccountScope: () => auth.scope,
  getAlbertAuthorization: auth.access,
}));

vi.mock('../albertWorkspace.js', () => ({
  getAlbertWorkspace: () => auth.workspace,
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  auth.scope = 'scope-a';
  auth.workspace = {
    owner: 'owner-a', origin: 'https://enterprise.example', accountId: 'account-a', providers: [], apiKey: null,
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('enterprise personal subscription policy', () => {
  // Unit: /me is the policy authority for one signed-in workspace. Missing and
  // non-boolean values must never authorize even if an OAuth grant is valid.
  it.each([undefined, false, 'true', true])('requires the exact boolean allow flag (%s)', async (flag) => {
    const fetcher = vi.fn(async () => Response.json({ id: 'account-a', allow_personal_subscriptions: flag }));
    vi.stubGlobal('fetch', fetcher);
    expect(await refreshAlbertPersonalSubscriptionPolicy()).toBe(flag === true);
    expect(allowsAlbertPersonalSubscriptions()).toBe(flag === true);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith('https://enterprise.example/api/v1/me', expect.objectContaining({
      headers: { Authorization: 'Bearer synthetic-token' }, redirect: 'error',
    }));
  });

  // Unit: two task admissions share one read. After expiry a failed read or an
  // explicit withdrawal must disable egress even for an existing workspace.
  it('deduplicates admissions and never reuses an expired allow', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: 'account-a', allow_personal_subscriptions: true }))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(Response.json({ id: 'account-a', allow_personal_subscriptions: false }));
    vi.stubGlobal('fetch', fetcher);
    expect(await Promise.all([refreshAlbertPersonalSubscriptionPolicy(), refreshAlbertPersonalSubscriptionPolicy()]))
      .toEqual([true, true]);
    expect(fetcher).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + 30_001);
    expect(allowsAlbertPersonalSubscriptions()).toBe(false);
    expect(await refreshAlbertPersonalSubscriptionPolicy()).toBe(false);
    vi.setSystemTime(Date.now() + 5_001);
    expect(await refreshAlbertPersonalSubscriptionPolicy()).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  // Unit: a slow response for the previous workspace must not authorize the
  // replacement account, including when they share the same server.
  it('drops an allow received after a workspace or account change', async () => {
    const response = Promise.withResolvers<Response>();
    const called = Promise.withResolvers<void>();
    vi.stubGlobal('fetch', vi.fn(() => {
      called.resolve();
      return response.promise;
    }));
    const decision = refreshAlbertPersonalSubscriptionPolicy();
    await called.promise;
    auth.scope = 'scope-b';
    auth.workspace = { ...auth.workspace!, owner: 'owner-b', accountId: 'account-b' };
    response.resolve(Response.json({ id: 'account-a', allow_personal_subscriptions: true }));
    expect(await decision).toBe(false);
    expect(allowsAlbertPersonalSubscriptions()).toBe(false);
  });
});
