import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_ALBERT_SERVER_URL } from '../../shared/albertServerUrl';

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

const configuredOrigin = new URL(DEFAULT_ALBERT_SERVER_URL).origin;

function deploymentMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: origin + '/oauth/authorize',
    token_endpoint: origin + '/oauth/token',
  };
}

// Browser integration: first sign-in opens the configured OAuth endpoint without
// an address form, while the desktop still times out and closes its callback.
it('opens the configured browser sign-in and times out after ten minutes', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fetcher = vi.fn().mockResolvedValue(Response.json(deploymentMetadata(configuredOrigin)));
  vi.stubGlobal('fetch', fetcher);
  const opened = Promise.withResolvers<string>();
  const observed = authorizeInBrowser(null, async (entry) => opened.resolve(entry))
    .catch((error: unknown) => error);

  try {
    const authorize = new URL(await opened.promise);
    expect(authorize.origin).toBe(configuredOrigin);
    expect(authorize.pathname).toBe('/oauth/authorize');
    expect(authorize.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      configuredOrigin + '/.well-known/oauth-authorization-server',
      expect.objectContaining({ redirect: 'error' }),
    );
    await vi.advanceTimersByTimeAsync(599_999);
    expect(await Promise.race([observed, Promise.resolve('pending')])).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(await observed).toMatchObject({ message: expect.stringContaining('[CONNECTION_TIMEOUT]') });
  } finally {
    vi.useRealTimers();
  }
});

// A misconfigured issuer or endpoint must never open a page on another host.
it.each(['issuer', 'authorization_endpoint', 'token_endpoint'])('rejects a mismatched %s before opening the browser', async (key) => {
  const metadata = { ...deploymentMetadata(configuredOrigin), [key]: 'https://other.example.test' };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(metadata)));
  const openBrowser = vi.fn();
  await expect(authorizeInBrowser(null, openBrowser)).rejects.toThrow('[CONNECTION_FAILED]');
  expect(openBrowser).not.toHaveBeenCalled();
});

// Browser integration regression: sign-in continues on the saved deployment
// and only replaces account state after the correct workspace is active.
it.each(['same account', 'different account'])('opens the saved deployment and binds a %s through the callback', async (change) => {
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

  const previousBinding = { ...scope.legacyBinding, origin: tenant };
  scope.binding = JSON.stringify(previousBinding);
  const oldGrant = JSON.stringify({ ...previousBinding, refreshToken: 'fixture-refresh' });
  scope.secrets.set(scope.owner, oldGrant);
  const result = await connectAlbertModel(async (entry) => {
    const authorize = new URL(entry);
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
  if (change === 'different account') {
    expect(result.dataOwnerId).toMatch(/^albert-/);
    expect(result.rememberAuthorization).toThrow(/Account changed/);
    expect(isAlbertWorkspaceAuthorized()).toBe(false);
    scope.owner = result.dataOwnerId;
  } else {
    expect(result.dataOwnerId).toBe('local-v1');
  }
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

  if (change === 'different account') {
    expect(scope.secrets.get('local-v1')).toBe(oldGrant);
    scope.owner = 'local-v1';
    expect(isAlbertWorkspaceAuthorized()).toBe(false);
    expect(hasAlbertAuthorization()).toBe(false);
  } else {
    expect(JSON.parse(scope.secrets.get('local-v1')!)).toMatchObject({
      origin: tenant, accountId: account.id, refreshToken: 'test-refresh',
    });
  }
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
