import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { shell } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: {}, shell: { openExternal: vi.fn() } }));
const scope = vi.hoisted(() => ({
  binding: {
    origin: 'https://enterprise.example',
    accountId: '52d47510-3929-4a94-a66b-bd794cf5dd0d',
    machineId: '52d47510-3929-4a94-a66b-bd794cf5dd0e',
  } as { origin: string; accountId: string; machineId: string; alternateGrant?: boolean },
  alternateSecret: null as string | null,
  bindingPresent: true,
  failBindingWrite: false,
  secret: null as string | null,
  owner: 'fixture-owner',
  boundaryPending: false,
  publishAuthState: vi.fn(),
}));
vi.mock('../authManager', () => ({
  publishAlbertAuthState: scope.publishAuthState,
  albertOAuthSecret: {
    read: (alternate?: boolean) => alternate ? scope.alternateSecret : scope.secret,
    write: (value: string, alternate?: boolean) => {
      if (alternate) scope.alternateSecret = value;
      else scope.secret = value;
      return true;
    },
    remove: (alternate?: boolean) => {
      if (alternate) scope.alternateSecret = null;
      else scope.secret = null;
    },
  },
}));
vi.mock('../appSessionState', () => ({
  activeOwnerScopeKey: () => scope.owner,
  getActiveAppSession: () => ({ mode: 'local' }),
  isAppSessionBoundaryPending: () => scope.boundaryPending,
}));
vi.mock('../userDataPath', () => ({ userDataPath: (path: string) => path }));
vi.mock('../utils/atomicWriteFile', () => ({
  readAtomicFileSync: () => scope.bindingPresent ? JSON.stringify(scope.binding) : null,
  atomicWriteFileSync: (_path: string, value: string) => {
    if (scope.failBindingWrite) throw new Error('fixture binding write failed');
    scope.binding = JSON.parse(value);
    scope.bindingPresent = true;
  },
}));

import { authorizeInBrowser, clearAlbertAuthorization, connectAlbertModel, getAlbertAuthorization, hasAlbertAuthorization, readAlbertEnterpriseProviders, restoreAlbertModelWorkspace, revokeAlbertAuthorization } from '../albertLogin';
import { getAlbertModelCatalog } from '../albertModelCatalog';
import { allowsAlbertPersonalSubscriptions, refreshAlbertPersonalSubscriptionPolicy } from '../albertSubscriptionPolicy';
import { getAlbertWorkspace, setAlbertWorkspace } from '../albertWorkspace';

const servers: ReturnType<typeof createServer>[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(shell.openExternal).mockReset();
  setAlbertWorkspace(null);
  clearAlbertAuthorization();
  scope.secret = scope.alternateSecret = null;
  scope.owner = 'fixture-owner';
  scope.boundaryPending = false;
  scope.publishAuthState.mockClear();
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

// Production catalog and grant restoration, unit tier with fake HTTP responses.
// The old browser tests covered PKCE and OAuth separately. A team model plus a
// personal item checks the live directory query, source isolation and both wire kinds.
const ids = [
  '00000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000006',
  '00000000-0000-4000-8000-000000000007',
];
const modelKey = { id: '00000000-0000-4000-8000-000000000008', api_key: 'fake-enterprise-key' };

function enterprisePage() {
  const models = ids.map((id, index) => ({
    id, display_name: `Model ${index + 1}`, kind: 'text', ownership_type: index === 2 ? 'user' : 'system',
    protocol: index === 1 ? 'openai_chat_completions' : 'openai_responses',
  }));
  return Response.json({ models, total_count: models.length, page: 1, page_size: 100 });
}

it('shows only the team directory and keeps the gateway protocol of every selectable Codex model', async () => {
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    expect(new URL(url).searchParams.get('owner')).toBe('team');
    expect(init.headers).toEqual({ Authorization: 'Bearer fake-enterprise-access' });
    return enterprisePage();
  });
  vi.stubGlobal('fetch', fetcher);
  const [provider] = await readAlbertEnterpriseProviders(scope.binding.origin, scope.binding.accountId, 'fake-enterprise-access');
  expect(provider?.models.codex?.map(model => [model.id, model.route?.wireProtocol ?? 'openai-responses']))
    .toEqual([[ids[0], 'openai-responses'], [ids[1], 'openai-chat']]);
  expect(provider?.models.pi).toBeUndefined();
});

// The live model directory must carry explicit tiers into all three picker
// entries. The enable flag alone does not establish a wire-level tier.
it.each([
  ['gpt-5.4', 'openai_responses', ['low', 'medium', 'high', 'xhigh']],
  ['deepseek-v4-flash', 'openai_chat_completions', ['high', 'max']],
] as const)('projects exact catalog tiers for %s only with authorized reasoning in %s', async (modelId, protocol, tiers) => {
  const raw = await enterprisePage().json();
  raw.models[0].supports_reasoning = true;
  raw.models[0].model = modelId + '@' + ids[0];
  raw.models[0].protocol = protocol;
  raw.models[1].supports_reasoning = true;
  raw.models[1].model = 'unknown-gateway-model@' + ids[1];
  vi.stubGlobal('fetch', async () => Response.json(raw));
  const [provider] = await readAlbertEnterpriseProviders(scope.binding.origin, scope.binding.accountId, 'fake-enterprise-access');
  setAlbertWorkspace({ owner: scope.owner, origin: scope.binding.origin, accountId: scope.binding.accountId,
    providers: [provider!], apiKey: 'fake-enterprise-key' });
  const models = getAlbertModelCatalog().providers[0]?.models;
  const expected = [tiers, []];
  expect(models?.codex?.map(model => model.efforts)).toEqual(expected);
  expect(models?.['claude-code']?.map(model => model.efforts)).toEqual(expected);
  expect(models?.pi?.map(model => model.efforts)).toEqual(expected);
});

it.each(['same owner', 'fast owner change'] as const)('restores the current grant and directory for %s', async (scenario) => {
  scope.secret = JSON.stringify({ ...scope.binding, refreshToken: 'fake-refresh', modelKey });
  const models = Promise.withResolvers<Response>();
  const fetcher = vi.fn(async (url: string) => {
    switch (new URL(url).pathname) {
      case '/oauth/token': return Response.json({
        access_token: 'fake-access', refresh_token: 'fake-rotated', expires_in: 3600,
      });
      case '/api/v1/me': return Response.json({ id: scope.binding.accountId });
      case '/api/v1/models': return models.promise;
      default: throw new Error('Restore should not provision another Key');
    }
  });
  vi.stubGlobal('fetch', fetcher);
  const pending = restoreAlbertModelWorkspace();
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
  if (scenario === 'fast owner change') scope.owner = 'different-owner';
  models.resolve(enterprisePage());
  const restored = await pending;
  if (scenario === 'fast owner change') expect(restored).toBeNull();
  else expect(restored).toMatchObject({ owner: scope.owner, origin: scope.binding.origin, accountId: scope.binding.accountId, apiKey: modelKey.api_key });
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(JSON.parse(scope.secret!).modelKey).toEqual(modelKey);
});

it('keeps an account with an empty enterprise directory signed in without provisioning any key', async () => {
  scope.secret = JSON.stringify({ ...scope.binding, refreshToken: 'fake-refresh' });
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ access_token: 'fake-access', refresh_token: 'fake-rotated', expires_in: 3600 }))
    .mockResolvedValueOnce(Response.json({ id: scope.binding.accountId }))
    .mockResolvedValueOnce(Response.json({ models: [], total_count: 0, page: 1, page_size: 100 }));
  vi.stubGlobal('fetch', fetcher);
  await expect(restoreAlbertModelWorkspace()).resolves.toEqual({ owner: scope.owner, origin: scope.binding.origin, accountId: scope.binding.accountId, providers: [], apiKey: null });
  expect(fetcher).toHaveBeenCalledTimes(3);
});

// Unit: renewal can return a 401 while an owner boundary pauses inference. Even
// if that boundary rolls back, the real authorization path must retire the workspace.
it.each([false, true])('closes the workspace when OAuth renewal fails (boundary pending: %s)', async (boundaryPending) => {
  scope.secret = JSON.stringify({ ...scope.binding, refreshToken: 'fake-refresh', modelKey });
  setAlbertWorkspace({ ...scope.binding, owner: scope.owner, providers: [], apiKey: modelKey.api_key });
  const renewal = Promise.withResolvers<Response>();
  vi.stubGlobal('fetch', vi.fn().mockReturnValue(renewal.promise));
  const authorization = getAlbertAuthorization();
  scope.boundaryPending = boundaryPending;
  renewal.resolve(new Response(null, { status: 401 }));
  await expect(authorization).resolves.toBeNull();
  scope.boundaryPending = false;
  expect(getAlbertWorkspace()).toBeNull();
  expect(scope.publishAuthState).toHaveBeenCalledOnce();
  expect(JSON.parse(scope.secret!)).not.toHaveProperty('refreshToken');
});

it('blocks inference while the currently bound key is being revoked on sign-out', async () => {
  scope.secret = JSON.stringify({ ...scope.binding, refreshToken: 'fake-refresh', modelKey });
  setAlbertWorkspace({ ...scope.binding, owner: scope.owner, providers: [], apiKey: modelKey.api_key });
  const deletion = Promise.withResolvers<Response>();
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ access_token: 'fake-access', refresh_token: 'fake-rotated', expires_in: 3600 }))
    .mockReturnValueOnce(deletion.promise)
    .mockResolvedValueOnce(new Response(null, { status: 200 }));
  vi.stubGlobal('fetch', fetcher);
  const pending = revokeAlbertAuthorization();
  expect(getAlbertWorkspace()).toBeNull();
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  expect(fetcher.mock.calls[1]).toEqual([scope.binding.origin + '/api/v1/api-keys/' + modelKey.id,
    expect.objectContaining({ method: 'DELETE', headers: { Authorization: 'Bearer fake-access' } })]);
  deletion.resolve(new Response(null, { status: 204 }));
  await pending;
  expect(scope.secret).toBeNull();
});

// Integration: a failed logout keeps the bound grant in the encrypted record. The real
// browser re-login entry must retire it before provisioning a new key. Direct logout
// tests can retry the same call but do not cover entering a new OAuth grant after logout.
it('retries the previous key and OAuth revocation on explicit enterprise sign-in', async () => {
  scope.secret = JSON.stringify({ ...scope.binding, refreshToken: 'old-refresh', modelKey });
  const fetchLoopback = fetch;
  let attempts = 0;
  let revokedOldKey = false;
  const operations: string[] = [];
  vi.mocked(shell.openExternal).mockImplementation(async (entry) => {
    const approve = await submitAddress(entry, scope.binding.origin);
    expect(approve.status).toBe(303);
    const authorize = new URL(approve.headers.get('location')!);
    const callback = new URL(authorize.searchParams.get('redirect_uri')!);
    callback.searchParams.set('state', authorize.searchParams.get('state')!);
    callback.searchParams.set('code', 'new-code');
    expect((await fetchLoopback(callback)).status).toBe(200);
  });
  vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
    const { origin, pathname } = new URL(url);
    if (origin !== scope.binding.origin) return fetchLoopback(url, init);
    switch (pathname) {
      case '/.well-known/oauth-authorization-server':
        return Response.json({ issuer: origin, authorization_endpoint: origin + '/oauth/authorize', token_endpoint: origin + '/oauth/token' });
      case '/oauth/token':
        attempts += 1;
        return Response.json({ access_token: 'new-access', refresh_token: `fresh-refresh-${attempts}`, expires_in: 3600 });
      case '/api/v1/me':
        return Response.json({ id: scope.binding.accountId, name: 'Fixture', email: 'fixture@example.test' });
      case '/api/v1/models':
        return Response.json({ models: [{ id: scope.binding.accountId, display_name: 'Fixture', kind: 'text',
          protocol: 'openai_responses', ownership_type: 'system' }], total_count: 1 });
      case '/api/v1/api-keys/' + modelKey.id: {
        expect(init?.headers).toMatchObject({ Authorization: 'Bearer new-access' });
        const status = revokedOldKey ? 404 : 204;
        revokedOldKey = true;
        operations.push('delete-old-key');
        return new Response(null, { status });
      }
      case '/oauth/revoke': {
        const token = (init?.body as URLSearchParams).get('token');
        operations.push(`revoke-${token}`);
        return new Response(null, { status: token === 'old-refresh' && attempts === 1 ? 503 : 200 });
      }
      case '/api/v1/api-keys':
        operations.push('create-new-key');
        return Response.json({ id: scope.binding.machineId, api_key: 'new-key' });
      default:
        throw new Error(`Unexpected fixture request to ${pathname}`);
    }
  });

  await expect(connectAlbertModel(true)).rejects.toThrow('Could not revoke the server authorization');
  expect(JSON.parse(scope.secret!)).toMatchObject({ refreshToken: 'old-refresh', modelKey });
  await expect(connectAlbertModel(true)).resolves.toMatchObject({ enterprise: true, apiKey: 'new-key' });
  expect(operations).toEqual([
    'delete-old-key', 'revoke-old-refresh', 'revoke-fresh-refresh-1',
    'delete-old-key', 'revoke-old-refresh', 'create-new-key',
  ]);
});

// Standard tier: the real browser/login, catalog and /me readers run against
// two fixture origins. The address-only cases could not detect a stale allow
// or a mixed directory. Reuse the same account ID with distinct model IDs and
// opposite policies, including an old allow that arrives after the commit.
it.each(['cancel', 'different account', 'failed binding write', 'success from settings', 'success from login'] as const)(
  'isolates the previous enterprise authorization on server change: %s',
  async (scenario) => {
    const oldBinding = scope.binding;
    const oldSecret = JSON.stringify({ ...oldBinding, refreshToken: 'old-refresh-fixture', modelKey });
    scope.secret = oldSecret;
    const nextOrigin = 'https://next.example.test';
    const nextKey = { id: ids[0]!, api_key: 'fresh-model-key-fixture' };
    const oldModel = '00000000-0000-4000-8000-000000000009';
    const loopback = fetch;
    const switchedPolicy = scenario === 'success from login';
    const lateOldPolicy = Promise.withResolvers<Response>();
    const oldPolicyPending = Promise.withResolvers<void>();
    let holdOldPolicy = false;
    const oldPolicy = () => Response.json({ id: oldBinding.accountId, allow_personal_subscriptions: true });
    const oldServerCalls = vi.fn(async (url: URL, init?: RequestInit) => {
      switch (url.pathname) {
        case '/oauth/token':
          expect((init?.body as URLSearchParams).get('refresh_token')).toBe('old-refresh-fixture');
          return Response.json({ access_token: 'old-access', refresh_token: 'old-refresh-fixture', expires_in: 3600 });
        case '/api/v1/models':
          expect(init?.headers).toEqual({ Authorization: 'Bearer old-access' });
          return Response.json({ models: [{
            id: oldModel, display_name: 'Old model', kind: 'text',
            protocol: 'openai_responses', ownership_type: 'system',
          }], total_count: 1 });
        case '/api/v1/me':
          expect(init?.headers).toEqual({ Authorization: 'Bearer old-access' });
          if (holdOldPolicy) {
            oldPolicyPending.resolve();
            return lateOldPolicy.promise;
          }
          return oldPolicy();
        default:
          throw new Error('Unexpected old fixture request: ' + url.pathname);
      }
    });
    const serverCalls = vi.fn(async (url: URL, init: RequestInit | undefined) => {
      expect(url.origin).toBe(nextOrigin);
      expect(JSON.stringify(init?.headers ?? {})).not.toContain(modelKey.api_key);
      switch (url.pathname) {
        case '/.well-known/oauth-authorization-server':
          expect(init?.headers).toBeUndefined();
          return Response.json({
            issuer: nextOrigin, authorization_endpoint: nextOrigin + '/oauth/authorize',
            token_endpoint: nextOrigin + '/oauth/token',
          });
        case '/oauth/token':
          expect((init?.body as URLSearchParams).get('grant_type')).toBe('authorization_code');
          expect((init?.body as URLSearchParams).get('refresh_token')).toBeNull();
          return Response.json({ access_token: 'next-access', refresh_token: 'next-refresh', expires_in: 3600 });
        case '/api/v1/me':
          expect(init?.headers).toEqual({ Authorization: 'Bearer next-access' });
          return Response.json({
            id: scenario === 'different account' ? ids[1] : oldBinding.accountId,
            name: 'Fixture', email: 'fixture@example.test',
            allow_personal_subscriptions: switchedPolicy,
          });
        case '/api/v1/models':
          expect(init?.headers).toEqual({ Authorization: 'Bearer next-access' });
          return enterprisePage();
        case '/api/v1/api-keys':
          expect(init?.method).toBe('POST');
          expect(init?.headers).toMatchObject({ Authorization: 'Bearer next-access' });
          return Response.json(nextKey);
        case '/oauth/revoke':
          expect((init?.body as URLSearchParams).get('token')).toBe('next-refresh');
          return new Response(null, { status: 200 });
        case '/api/v1/api-keys/' + nextKey.id:
          return new Response(null, { status: 204 });
        default:
          throw new Error('Unexpected fixture request: ' + url.pathname);
      }
    });
    vi.stubGlobal('fetch', (raw: string | URL, init?: RequestInit) => {
      const url = new URL(raw);
      if (url.hostname === '127.0.0.1') return loopback(raw, init);
      return url.origin === oldBinding.origin ? oldServerCalls(url, init) : serverCalls(url, init);
    });

    vi.mocked(shell.openExternal).mockImplementation(async (entry) => {
      const form = await (await loopback(entry)).text();
      expect(form).toContain(`value="${oldBinding.origin}"`);
      expect(form).not.toContain('readonly');
      if (scenario === 'cancel') {
        const cancel = new URL(form.match(/action="([^"]+)"/)![1]!, entry);
        expect((await loopback(cancel, { method: 'POST', headers: { Origin: cancel.origin } })).status).toBe(200);
        return;
      }
      const response = await submitAddress(entry, nextOrigin);
      expect(response.status).toBe(303);
      const authorize = new URL(response.headers.get('location')!);
      expect(authorize.origin).toBe(nextOrigin);
      const callback = new URL(authorize.searchParams.get('redirect_uri')!);
      callback.searchParams.set('state', authorize.searchParams.get('state')!);
      callback.searchParams.set('code', 'fresh-code-fixture');
      expect((await loopback(callback)).status).toBe(200);
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    let pendingOldPolicy: Promise<boolean> | undefined;
    const expectVisibleModels = (origin: string, models: string[]) => {
      const providers = getAlbertModelCatalog().providers;
      expect(providers).toHaveLength(1);
      for (const agent of ['codex', 'claude-code', 'pi'] as const) {
        expect(providers[0]?.models[agent]?.map(model => [model.id, model.route?.baseUrl]))
          .toEqual(models.map(model => [model, origin + '/v1']));
      }
      return providers[0]!.id;
    };
    try {
      const oldWorkspace = await restoreAlbertModelWorkspace();
      if (!oldWorkspace) throw new Error('Expected the initial enterprise workspace');
      setAlbertWorkspace(oldWorkspace);
      const oldProvider = expectVisibleModels(oldBinding.origin, [oldModel]);
      await expect(refreshAlbertPersonalSubscriptionPolicy()).resolves.toBe(true);
      const savedOldSecret = scope.secret;
      if (scenario === 'success from settings') {
        holdOldPolicy = true;
        vi.setSystemTime(Date.now() + 30_001);
        pendingOldPolicy = refreshAlbertPersonalSubscriptionPolicy();
        await oldPolicyPending.promise;
      }

      const pending = connectAlbertModel(true, scenario !== 'success from login');
      if (scenario === 'cancel') {
        await expect(pending).rejects.toThrow('[CONNECTION_CANCELLED]');
        expect(serverCalls).not.toHaveBeenCalled();
      } else if (scenario === 'different account') {
        await expect(pending).rejects.toThrow('linked to another');
        expect(serverCalls.mock.calls.at(-1)?.[0].pathname).toBe('/oauth/revoke');
      } else {
        const candidate = await pending;
        if (!candidate.enterprise) throw new Error('Expected an enterprise connection');
        expect(candidate.providers[0]?.models.codex?.[0]?.route?.baseUrl).toBe(nextOrigin + '/v1');
        expect(candidate.apiKey).toBe(nextKey.api_key);
        expect(scope.binding).toEqual(oldBinding);
        expect(scope.secret).toBe(savedOldSecret);
        scope.boundaryPending = true;
        expect(getAlbertModelCatalog().providers).toEqual([]);
        expect(allowsAlbertPersonalSubscriptions()).toBe(false);
        scope.owner = 'fixture-owner-next-generation';
        if (scenario === 'failed binding write') {
          scope.failBindingWrite = true;
          expect(() => candidate.rememberAuthorization()).toThrow('fixture binding write failed');
          setAlbertWorkspace({ ...oldWorkspace, owner: scope.owner });
          scope.boundaryPending = false;
          await candidate.discard();
          expect(allowsAlbertPersonalSubscriptions()).toBe(false);
        } else {
          candidate.rememberAuthorization();
          setAlbertWorkspace({ owner: scope.owner, origin: candidate.origin, accountId: candidate.accountId,
            providers: candidate.providers, apiKey: candidate.apiKey });
          scope.boundaryPending = false;
          expect(scope.binding).toMatchObject({ origin: nextOrigin, accountId: oldBinding.accountId });
          expect(scope.binding.machineId).not.toBe(oldBinding.machineId);
          expect(scope.secret).toBeNull();
          expect(JSON.parse(scope.alternateSecret!)).toMatchObject({ refreshToken: 'next-refresh', modelKey: nextKey });
          await expect(getAlbertAuthorization()).resolves.toEqual({ origin: nextOrigin, accessToken: 'next-access' });
          expect(expectVisibleModels(nextOrigin, [ids[0]!, ids[1]!])).not.toBe(oldProvider);
          expect(allowsAlbertPersonalSubscriptions()).toBe(false);
          await expect(refreshAlbertPersonalSubscriptionPolicy()).resolves.toBe(switchedPolicy);
          if (pendingOldPolicy) {
            lateOldPolicy.resolve(oldPolicy());
            await expect(pendingOldPolicy).resolves.toBe(false);
          }
          expect(allowsAlbertPersonalSubscriptions()).toBe(switchedPolicy);
          expect(serverCalls.mock.calls.filter(([url]) => url.pathname === '/api/v1/me')).toHaveLength(2);
          await revokeAlbertAuthorization();
          expect(scope.alternateSecret).toBeNull();
          expect(getAlbertModelCatalog().providers).toEqual([]);
          expect(allowsAlbertPersonalSubscriptions()).toBe(false);
          expect(new Set(serverCalls.mock.calls.map(([url]) => url.origin))).toEqual(new Set([nextOrigin]));
          return;
        }
      }
      expect(scope.binding).toEqual(oldBinding);
      expect(scope.secret).toBe(savedOldSecret);
      expect(scope.alternateSecret).toBeNull();
      expect(expectVisibleModels(oldBinding.origin, [oldModel])).toBe(oldProvider);
      await expect(refreshAlbertPersonalSubscriptionPolicy()).resolves.toBe(true);
    } finally {
      lateOldPolicy.resolve(oldPolicy());
      await pendingOldPolicy;
      vi.useRealTimers();
      clearAlbertAuthorization();
      scope.binding = oldBinding;
      scope.failBindingWrite = false;
    }
  },
);

// Opt-in integration with two isolated backend processes and PostgreSQL.
// The regular fixtures cover a legacy /me and forced commit failures. This
// case proves the real auth, directory and per-member policy contract.
it.skipIf(!process.env.AIBERT_TEST_ENTERPRISE_ORIGINS)(
  'logs in, switches origin and applies real backend member policy',
  async () => {
    const origins = process.env.AIBERT_TEST_ENTERPRISE_ORIGINS!.split(',').map(value => new URL(value));
    expect(origins).toHaveLength(2);
    expect(origins.every(url => url.protocol === 'http:' && url.hostname === '127.0.0.1' &&
      url.port && url.href === url.origin + '/')).toBe(true);
    const [a, b] = origins.map(url => url.origin);
    const admin = { email: 'integration@example.test', password: 'isolated-fixture-password-391' };
    const member = { ...admin, email: 'member-integration@example.test' };
    const login = async (origin: string, credentials: typeof admin, adminOnly = false) => {
      const response = await fetch(origin + '/api/auth/v1' + (adminOnly ? '/admin/login' : '/login'), {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(credentials),
      });
      expect(response.status, await response.text()).toBe(200);
      return response.headers.getSetCookie().map(cookie => cookie.split(';', 1)[0]).join('; ');
    };
    const accountId = 'a29f8199-a557-4308-a015-cffc1dda1e10';
    const previous = scope.binding;
    scope.bindingPresent = false;
    const activate = async (origin: string, changing: boolean) => {
      vi.mocked(shell.openExternal).mockImplementation(async entry => {
        const address = await submitAddress(entry, origin);
        expect(address.status).toBe(303);
        const redirect = await fetch(address.headers.get('location')!, { redirect: 'manual' });
        expect(redirect.status).toBe(302);
        const requestId = new URL(redirect.headers.get('location')!).searchParams.get('request_id');
        const cookie = await login(origin, member);
        const requestUrl = origin + '/api/auth/v1/client-requests/' + requestId;
        const details = await (await fetch(requestUrl, { headers: { Cookie: cookie } })).json();
        expect(details.user.id).toBe(accountId);
        const approval = await fetch(requestUrl + '/complete', {
          method: 'POST',
          headers: { Cookie: cookie, Origin: origin, 'X-CSRF-Token': details.csrf_token, 'content-type': 'application/json' },
          body: JSON.stringify({ approved_scopes: details.scopes }),
        });
        const response = await approval.text();
        expect(approval.status, response).toBe(200);
        const callback = new URL(JSON.parse(response).launch_url);
        expect(callback.hostname).toBe('127.0.0.1');
        expect((await fetch(callback)).status).toBe(200);
      });
      const connection = await connectAlbertModel(true, changing);
      if (!connection.enterprise) throw new Error('Expected an enterprise connection');
      connection.rememberAuthorization();
      setAlbertWorkspace({ owner: scope.owner, origin: connection.origin, accountId: connection.accountId,
        providers: connection.providers, apiKey: connection.apiKey });
      expect(getAlbertModelCatalog().providers[0]?.models.pi?.[0]?.route?.baseUrl).toBe(origin + '/v1');
      expect(connection.apiKey).toBeTruthy();
      return connection.providers[0]!.id;
    };
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const firstProvider = await activate(a!, false);
      expect(await refreshAlbertPersonalSubscriptionPolicy()).toBe(true);
      expect(await activate(b!, true)).not.toBe(firstProvider);
      expect(allowsAlbertPersonalSubscriptions()).toBe(false);
      expect(await refreshAlbertPersonalSubscriptionPolicy()).toBe(false);
      const cookie = await login(b!, admin, true);
      for (const allowed of [true, false]) {
        const response = await fetch(b! + '/api/admin/v1/users/' + accountId, {
          method: 'PATCH', headers: { Cookie: cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ allow_personal_subscriptions: allowed }),
        });
        expect(response.status, await response.text()).toBe(200);
        vi.setSystemTime(Date.now() + 30_001);
        expect(await refreshAlbertPersonalSubscriptionPolicy()).toBe(allowed);
      }
      await revokeAlbertAuthorization();
    } finally {
      vi.useRealTimers();
      scope.binding = previous;
      scope.bindingPresent = true;
    }
  },
  30_000,
);
