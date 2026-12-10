import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: {}, shell: {} }));
const scope = vi.hoisted(() => ({
  legacyBinding: { origin: 'https://enterprise.example', accountId: '52d47510-3929-4a94-a66b-bd794cf5dd0d', machineId: '52d47510-3929-4a94-a66b-bd794cf5dd0e' },
  binding: null as string | null,
  owner: 'local-v1',
  secrets: new Map<string, string>(),
}));
vi.mock('../authManager', () => ({
  albertDeviceIdentitySecret: { read: () => null },
  albertOAuthSecret: {
    read: (owner: string) => scope.secrets.get(owner),
    write: (value: string, owner: string) => { scope.secrets.set(owner, value); return true; },
    remove: (owner: string) => { scope.secrets.delete(owner); },
  },
  publishAlbertAuthState: vi.fn(),
}));
vi.mock('../appSessionState', async (importOriginal) => ({
  ...await importOriginal<typeof import('../appSessionState')>(),
  activeOwnerScopeKey: () => scope.owner,
  getActiveAppSession: () => ({ mode: 'local', dataOwnerId: scope.owner }),
  isAppSessionBoundaryPending: () => false,
}));
vi.mock('../userDataPath', () => ({ userDataPath: (path: string) => path }));
vi.mock('../utils/atomicWriteFile', () => ({
  readAtomicFileSync: () => scope.binding ?? JSON.stringify(scope.legacyBinding),
  atomicWriteFileSync: (_path: string, binding: string) => { scope.binding = binding; },
}));

import {
  authorizeInBrowser, clearAlbertAuthorization, connectAlbertModel, getAlbertAuthorization,
  getAlbertAccountProfile, hasAlbertAuthorization, isAlbertWorkspaceAuthorized, prepareAlbertModelsForAccount, restoreAlbertSignIn, revokeAlbertAuthorization,
} from '../albertLogin';

const servers: ReturnType<typeof createServer>[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  clearAlbertAuthorization();
  scope.secrets.clear();
  scope.binding = null;
  scope.owner = 'local-v1';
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

// Browser integration. The existing tenant-switch tests only cover the saved
// address. A new profile starts with the enterprise URL and can wait past two minutes.
it('prefills the first server address and reports a ten-minute authorization timeout', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const opened = Promise.withResolvers<string>();
  const result = authorizeInBrowser(null, async (entry) => opened.resolve(entry));
  const observed = result.catch((error: unknown) => error);

  try {
    const entry = await opened.promise;
    const form = await fetch(entry, { headers: { 'Accept-Language': 'zh-CN' } });
    const html = await form.text();
    expect(html).toContain('value="https://cac.century-albert.com:5173/"');
    expect(html).toContain('登录已超时');
    await vi.advanceTimersByTimeAsync(599_999);
    const stillOpen = await fetch(entry);
    expect(stillOpen.status).toBe(200);
    await stillOpen.text();
    await vi.advanceTimersByTimeAsync(1);
    expect(await observed).toMatchObject({ message: expect.stringContaining('[CONNECTION_TIMEOUT]') });
  } finally {
    vi.useRealTimers();
  }
});

// Browser integration regression for the saved address and account mismatch in desktop login.
// The older callback test stopped at token exchange and never verified workspace ownership.
it.each(['different server', 'different account'])('allows an edited address and isolates a %s', async (change) => {
  let tenant: string;
  let tokenRequests = 0;
  let codeVerifier = '';
  let modelKeyRequests = 0;
  const modelId = '00000000-0000-4000-8000-000000000001';
  const responsesId = '00000000-0000-4000-8000-000000000002';

  const account = {
    id: change === 'different account' ? '52d47510-3929-4a94-a66b-bd794cf5dd0f' : scope.legacyBinding.accountId,
    name: 'Fixture Account', email: 'fixture@example.test',
  };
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
    if (request.url === '/api/v1/me') {
      expect(request.headers.authorization).toBe('Bearer test-access');
      response.end(JSON.stringify(account));
      return;
    }
    if (request.url?.startsWith('/api/v1/models?')) {
      expect(request.headers.authorization).toBe('Bearer test-access');
      const textModel = {
        id: modelId, model: `deepseek-v4-flash@stable@${modelId}`, display_name: 'Company Chat',
        kind: 'text', protocol: 'openai_chat_completions',
      };
      response.end(JSON.stringify(request.url.includes('page=1&')
        ? { models: Array.from({ length: 100 }, () => textModel), total_count: 102 }
        : { models: [
            { id: responsesId, display_name: 'Company Reasoning', kind: 'text', protocol: 'openai_responses',
              supports_reasoning: true, reasoning_efforts: ['low', 'high'], context_window_tokens: 128000 },
            { id: account.id, display_name: 'Image', kind: 'image', protocol: 'image_generation' },
          ], total_count: 102 }));
      return;
    }
    if (request.url === '/api/v1/api-keys' && request.method === 'POST') {
      modelKeyRequests++;
      response.end(JSON.stringify({ id: account.id, api_key: 'fixture-model-key' }));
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

  const previous = change === 'different server' ? scope.legacyBinding.origin : tenant;
  const previousBinding = { ...scope.legacyBinding, origin: previous };
  scope.binding = JSON.stringify(previousBinding);
  const oldGrant = JSON.stringify({ ...previousBinding, refreshToken: 'fixture-refresh' });
  scope.secrets.set(scope.owner, oldGrant);
  const result = await connectAlbertModel(async (entry) => {
    expect(entry).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/connect\/[\w-]+$/);
    const form = await fetch(entry);
    expect(form.headers.get('referrer-policy')).toBe('same-origin');
    expect(await form.text()).toContain(`value="${previous}" placeholder="https://your-server.example.com" autofocus`);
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
  expect(result.dataOwnerId).toMatch(/^albert-/);
  expect(result.rememberAuthorization).toThrow(/Account changed/);
  expect(isAlbertWorkspaceAuthorized()).toBe(false);
  scope.owner = result.dataOwnerId;
  expect(result.rememberAuthorization()).toMatchObject(account);
  expect(isAlbertWorkspaceAuthorized()).toBe(true);
  await expect(getAlbertAccountProfile()).resolves.toMatchObject(account);
  // Login integration: previous coverage stopped after authorizing. A full page
  // and one more row exercise deduplication, the member's second protocol, and key reuse.
  const models = await prepareAlbertModelsForAccount(false);
  expect(models.config.runtimes.pi?.models).toMatchObject([
    // The configured alias is independent of the upstream identity and the gateway route.
    { id: modelId, upstreamModelId: 'deepseek-v4-flash@stable', icon: 'deepseek', name: 'Company Chat', piApi: 'openai-completions' },
    { id: responsesId, piApi: 'openai-responses', contextWindow: 128000, reasoningEfforts: ['low', 'high'] },
  ]);
  expect(models.config.runtimes.pi?.models).toHaveLength(2);
  expect(models.config.runtimes.pi?.models[1]).not.toHaveProperty('upstreamModelId');
  expect(models.keys).toEqual({ pi: 'fixture-model-key' });
  await expect(prepareAlbertModelsForAccount(true)).resolves.toMatchObject({ keys: {} });
  expect(modelKeyRequests).toBe(1);

  expect(scope.secrets.get('local-v1')).toBe(oldGrant);
  scope.owner = 'local-v1';
  expect(isAlbertWorkspaceAuthorized()).toBe(false);
  expect(hasAlbertAuthorization()).toBe(false);
});

// Cold-start regression: pre-existing local mode or a saved address can exist without a grant.
it('keeps the workspace locked until a saved grant is successfully refreshed', async () => {
  await expect(restoreAlbertSignIn()).resolves.toBe(false);
  expect(isAlbertWorkspaceAuthorized()).toBe(false);

  scope.secrets.set(scope.owner, JSON.stringify({ ...scope.legacyBinding, refreshToken: 'fixture-refresh' }));
  const fetcher = vi.fn().mockResolvedValue(Response.json({
    access_token: 'test-access', refresh_token: 'test-refresh', expires_in: 3600,
  }));
  vi.stubGlobal('fetch', fetcher);
  await expect(Promise.all([restoreAlbertSignIn(), restoreAlbertSignIn()])).resolves.toEqual([true, true]);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(isAlbertWorkspaceAuthorized()).toBe(true);
});

// Regression: after Desktop sign-out the self-hosted server still accepted the grant.
it('revokes the saved grant at its bound origin before clearing local credentials', async () => {
  scope.secrets.set(scope.owner, JSON.stringify({ ...scope.legacyBinding, refreshToken: 'fixture-refresh' }));
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe(scope.legacyBinding.origin + '/oauth/revoke');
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
  expect(scope.secrets.has(scope.owner)).toBe(false);
  expect(hasAlbertAuthorization()).toBe(false);
});

it('leaves the grant available for retry when the server cannot confirm revocation', async () => {
  scope.secrets.set(scope.owner, JSON.stringify({ ...scope.legacyBinding, refreshToken: 'fixture-refresh' }));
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
  scope.secrets.set(scope.owner, JSON.stringify({ ...scope.legacyBinding, refreshToken: 'fixture-refresh' }));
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
  expect(scope.secrets.has(scope.owner)).toBe(false);
  expect(hasAlbertAuthorization()).toBe(false);
});
