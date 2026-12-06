import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearAlbertAuthorization, getAlbertAuthorization, getAlbertTelemetryAuthorization } from '../albertLogin';

const binding = {
  origin: 'https://private.example.test:8443',
  accountId: '00000000-0000-4000-8000-000000000001',
  machineId: '00000000-0000-4000-8000-000000000002',
};
const { storage, lifecycle } = vi.hoisted(() => ({
  storage: { value: '', write: vi.fn(), remove: vi.fn() },
  lifecycle: { mode: 'local', scope: 'local:1' },
}));

vi.mock('electron', () => ({ app: {}, shell: {} }));
vi.mock('../userDataPath', () => ({ userDataPath: (name: string) => name }));
vi.mock('../utils/atomicWriteFile', () => ({ readAtomicFileSync: () => JSON.stringify(binding) }));
vi.mock('../authManager', () => ({
  albertOAuthSecret: { read: () => storage.value, write: storage.write, remove: storage.remove },
}));
vi.mock('../appSessionState', async (importOriginal) => ({
  ...await importOriginal<typeof import('../appSessionState')>(),
  activeOwnerScopeKey: () => lifecycle.scope,
  getActiveAppSession: () => ({ mode: lifecycle.mode, dataOwnerId: 'local-v1' }),
  isAppSessionBoundaryPending: () => false,
}));

beforeEach(() => {
  lifecycle.mode = 'local';
  lifecycle.scope = 'local:1';
  storage.remove.mockImplementation(() => { storage.value = ''; });
  storage.write.mockImplementation((value: string) => { storage.value = value; return true; });
  clearAlbertAuthorization();
  storage.value = JSON.stringify({ ...binding, refreshToken: 'fake-original' });
  vi.clearAllMocks();
});

afterEach(() => vi.unstubAllGlobals());

const tokenResponse = () => Response.json({
  access_token: 'fake-access', refresh_token: 'fake-replacement', expires_in: 3600,
});

// Unit contract for the rotating grant: concurrent clicks and lost responses
// must never reuse a consumed token, and sign-out must not restore it.
describe('AIbert feedback authorization', () => {
  it('refreshes a saved grant once and persists only the replacement refresh token', async () => {
    const send = vi.fn<typeof fetch>(async () => {
      expect(storage.value).toBe('');
      return tokenResponse();
    });
    vi.stubGlobal('fetch', send);

    const expected = { origin: binding.origin, accessToken: 'fake-access' };
    await expect(Promise.all([getAlbertAuthorization(), getAlbertAuthorization()])).resolves.toEqual([expected, expected]);
    await expect(getAlbertAuthorization()).resolves.toEqual(expected);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]?.[0]).toBe(`${binding.origin}/oauth/token`);
    expect((send.mock.calls[0]?.[1]?.body as URLSearchParams).get('refresh_token')).toBe('fake-original');
    expect(JSON.parse(storage.value)).toMatchObject({ ...binding, refreshToken: 'fake-replacement' });
  });

  it('requires reauthorization after a refresh with an uncertain outcome', async () => {
    const send = vi.fn().mockRejectedValue(new Error('lost response'));
    vi.stubGlobal('fetch', send);
    await expect(getAlbertAuthorization()).resolves.toBeNull();
    await expect(getAlbertAuthorization()).resolves.toBeNull();
    expect(send).toHaveBeenCalledOnce();
  });

  it('preserves an approved grant for reconnect if the server never received the refresh request', async () => {
    storage.value = JSON.stringify({ ...binding, refreshToken: 'fake-original', scope: 'device:bind session:report' });
    const refused = new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    const send = vi.fn().mockRejectedValueOnce(refused).mockResolvedValueOnce(Response.json({
      access_token: 'fake-access', refresh_token: 'fake-replacement', expires_in: 3600,
      scope: 'device:bind session:report', grant_id: binding.accountId,
    }));
    vi.stubGlobal('fetch', send);
    await expect(getAlbertTelemetryAuthorization()).rejects.toBe(refused);
    await expect(getAlbertTelemetryAuthorization()).resolves.toMatchObject({ ...binding, accessToken: 'fake-access' });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('does not refresh legacy sign-ins without session reporting permission in the background', async () => {
    const send = vi.fn();
    vi.stubGlobal('fetch', send);
    await expect(getAlbertTelemetryAuthorization()).resolves.toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('drops a token that arrives after the owner changes', async () => {
    const reply = Promise.withResolvers<Response>();
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(reply.promise));
    const previous = getAlbertAuthorization();
    lifecycle.scope = 'signed-out:2';
    lifecycle.mode = 'signed-out';
    reply.resolve(tokenResponse());
    await expect(previous).resolves.toBeNull();
    expect(storage.write).not.toHaveBeenCalled();
  });
});
