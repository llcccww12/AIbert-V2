import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: {}, shell: {} }));
const scope = vi.hoisted(() => ({
  binding: { origin: 'https://enterprise.example', accountId: '52d47510-3929-4a94-a66b-bd794cf5dd0d', machineId: '52d47510-3929-4a94-a66b-bd794cf5dd0e' },
  secret: null as string | null,
}));
vi.mock('../authManager', () => ({
  albertOAuthSecret: {
    read: () => scope.secret,
    write: (value: string) => { scope.secret = value; return true; },
    remove: () => { scope.secret = null; },
  },
}));
vi.mock('../appSessionState', () => ({
  activeOwnerScopeKey: () => 'fixture-owner',
  getActiveAppSession: () => ({ mode: 'local' }),
  isAppSessionBoundaryPending: () => false,
}));
vi.mock('../userDataPath', () => ({ userDataPath: (path: string) => path }));
vi.mock('../utils/atomicWriteFile', () => ({ readAtomicFileSync: () => JSON.stringify(scope.binding) }));

import { authorizeInBrowser, getAlbertAuthorization, hasAlbertAuthorization, revokeAlbertAuthorization } from '../albertLogin';

const servers: ReturnType<typeof createServer>[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  scope.secret = null;
  for (const server of servers.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
});

function submitAddress(entry: string, server: string, origin = new URL(entry).origin) {
  return fetch(entry, {
    method: 'POST',
    redirect: 'manual',
    headers: { Origin: origin },
    body: new URLSearchParams({ server }),
  });
}

it('reports an unfinished browser authorization as a timeout', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await expect(authorizeInBrowser(null, async () => {
      vi.advanceTimersByTime(120_000);
    })).rejects.toThrow('[CONNECTION_TIMEOUT]');
  } finally {
    vi.useRealTimers();
  }
});

it('opens a blank local form and exchanges only the matching deployment callback', async () => {
  let tenant: string;
  let tokenRequests = 0;
  let codeVerifier = '';
  const fixture = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/.well-known/oauth-authorization-server') {
      response.end(JSON.stringify({
        issuer: tenant,
        authorization_endpoint: tenant + '/oauth/authorize',
        token_endpoint: tenant + '/oauth/token',
      }));
      return;
    }
    if (request.url === '/oauth/token' && request.method === 'POST') {
      ++tokenRequests;
      let body = '';
      for await (const chunk of request) body += chunk;
      codeVerifier = new URLSearchParams(body).get('code_verifier') ?? '';
      response.end(JSON.stringify({ access_token: 'test-access', refresh_token: 'test-refresh', expires_in: 60 }));
      return;
    }
    response.writeHead(404).end();
  });
  servers.push(fixture);
  await new Promise<void>((resolve, reject) => fixture.once('error', reject).listen(0, '127.0.0.1', resolve));
  tenant = `http://127.0.0.1:${(fixture.address() as AddressInfo).port}`;

  const result = await authorizeInBrowser(null, async (entry) => {
    expect(entry).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/connect\/[\w-]+$/);
    const form = await fetch(entry);
    expect(form.headers.get('referrer-policy')).toBe('same-origin');
    expect(await form.text()).toContain('name="server" type="url" required maxlength="2048" value=""');
    expect((await submitAddress(entry, tenant, 'https://untrusted.example')).status).toBe(400);
    expect((await submitAddress(entry, 'https://cindy.app')).status).toBe(400);

    const redirect = await submitAddress(entry, tenant);
    expect(redirect.status).toBe(303);
    const authorize = new URL(redirect.headers.get('location')!);
    expect(authorize.origin).toBe(tenant);
    expect(authorize.pathname).toBe('/oauth/authorize');
    const callback = new URL(authorize.searchParams.get('redirect_uri')!);
    callback.searchParams.set('code', 'test-code');
    callback.searchParams.set('state', 'x'.repeat(43));
    expect((await fetch(callback)).status).toBe(400);
    expect(tokenRequests).toBe(0);

    callback.searchParams.set('state', authorize.searchParams.get('state')!);
    expect((await fetch(callback)).status).toBe(200);
    expect(tokenRequests).toBe(1);
    expect(createHash('sha256').update(codeVerifier).digest('base64url'))
      .toBe(authorize.searchParams.get('code_challenge'));
  });
  expect(result.origin).toBe(tenant);
  expect(result.tokens.access_token).toBe('test-access');
});

it('keeps an already bound deployment fixed', async () => {
  const bound = 'https://bound.example';
  await expect(authorizeInBrowser(bound, async (entry) => {
    const page = await fetch(entry);
    expect(await page.text()).toContain(`value="${bound}"`);
    expect((await submitAddress(entry, 'https://another.example')).status).toBe(400);
    throw new Error('Test stopped browser authorization');
  })).rejects.toThrow('Test stopped browser authorization');
});

// Regression: after Desktop sign-out the self-hosted server still accepted the grant.
it('revokes the saved grant at its bound origin before clearing local credentials', async () => {
  scope.secret = JSON.stringify({ ...scope.binding, refreshToken: 'fixture-refresh' });
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe(scope.binding.origin + '/oauth/revoke');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({
      client_id: 'monkeyai-desktop', token: 'fixture-refresh', token_type_hint: 'refresh_token',
    });
    expect(hasAlbertAuthorization()).toBe(true);
    return new Response(null, { status: 200 });
  });
  vi.stubGlobal('fetch', fetcher);

  await revokeAlbertAuthorization();

  expect(fetcher).toHaveBeenCalledOnce();
  expect(scope.secret).toBeNull();
  expect(hasAlbertAuthorization()).toBe(false);
});

it('leaves the grant available for retry when the server cannot confirm revocation', async () => {
  scope.secret = JSON.stringify({ ...scope.binding, refreshToken: 'fixture-refresh' });
  const fetcher = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 200 }));
  vi.stubGlobal('fetch', fetcher);

  await expect(revokeAlbertAuthorization()).rejects.toThrow();
  expect(hasAlbertAuthorization()).toBe(true);
  await revokeAlbertAuthorization();
  expect(hasAlbertAuthorization()).toBe(false);
});

it('does not restore a refresh result received after its grant was revoked', async () => {
  scope.secret = JSON.stringify({ ...scope.binding, refreshToken: 'fixture-refresh' });
  const refresh = Promise.withResolvers<Response>();
  const fetcher = vi.fn()
    .mockReturnValueOnce(refresh.promise)
    .mockResolvedValueOnce(new Response(null, { status: 200 }));
  vi.stubGlobal('fetch', fetcher);

  const pending = getAlbertAuthorization();
  await revokeAlbertAuthorization();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[1]?.[1]?.body.get('token')).toBe('fixture-refresh');
  refresh.resolve(Response.json({ access_token: 'late-access', refresh_token: 'late-refresh', expires_in: 60 }));

  expect(await pending).toBeNull();
  expect(scope.secret).toBeNull();
  expect(hasAlbertAuthorization()).toBe(false);
});
