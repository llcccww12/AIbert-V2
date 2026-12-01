import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { type AddressInfo } from 'node:net';
import { app, shell } from 'electron';
import type { CustomProviderConfig } from '@cindy/model-providers';
import { BRAND_NAME } from '@cindy/maker-shared/branding';
import { parseAlbertServerUrl } from '../shared/albertServerUrl';
import { userDataPath } from './userDataPath';
import { atomicWriteFileSync, readAtomicFileSync } from './utils/atomicWriteFile';
import { activeOwnerScopeKey, getActiveAppSession, isAppSessionBoundaryPending } from './appSessionState';
import { albertOAuthSecret } from './authManager';

const clientId = 'monkeyai-desktop';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const profileBindingFile = 'aibert-server.json';

interface AlbertProfileBinding {
  origin: string;
  accountId: string;
  machineId: string;
}

interface AlbertTokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  scope?: string;
  grant_id?: string;
}

interface SavedAlbertGrant extends AlbertProfileBinding {
  refreshToken: string;
  scope?: string;
}

let authorization: (AlbertProfileBinding & { tokens: AlbertTokens; expiresAt: number }) | null = null;
let refreshPending: { owner: string; scope: string | undefined; result: Promise<AlbertTokens | null> } | null = null;

function activeAlbertProfile(): AlbertProfileBinding | null {
  return getActiveAppSession().mode === 'local' && !isAppSessionBoundaryPending()
    ? readAlbertProfileBinding()
    : null;
}

function matchesAlbertProfile(binding: AlbertProfileBinding, other: Partial<AlbertProfileBinding> | null): boolean {
  return other?.origin === binding.origin && other.accountId === binding.accountId && other.machineId === binding.machineId;
}

function readAlbertGrant(binding: AlbertProfileBinding): SavedAlbertGrant | null {
  const raw = albertOAuthSecret.read();
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as Partial<SavedAlbertGrant> | null;
    return matchesAlbertProfile(binding, saved) && typeof saved?.refreshToken === 'string' && saved.refreshToken
      ? { ...binding, refreshToken: saved.refreshToken, scope: saved.scope } : null;
  } catch {
    return null;
  }
}

function rememberAlbertAuthorization(binding: AlbertProfileBinding, tokens: AlbertTokens): void {
  authorization = { ...binding, tokens, expiresAt: Date.now() + tokens.expires_in * 1000 };
  albertOAuthSecret.write(JSON.stringify({ ...binding, refreshToken: tokens.refresh_token, scope: tokens.scope }));
}

export function clearAlbertAuthorization(accessToken?: string): void {
  if (accessToken && authorization?.tokens.access_token !== accessToken) return;
  albertOAuthSecret.remove();
  authorization = null;
}

export function hasAlbertAuthorization(): boolean {
  const binding = activeAlbertProfile();
  return Boolean(binding && (matchesAlbertProfile(binding, authorization) || refreshPending || readAlbertGrant(binding)));
}

export async function getAlbertAuthorization(): Promise<{ origin: string; accessToken: string } | null> {
  const binding = activeAlbertProfile();
  if (!binding) return null;
  if (authorization && matchesAlbertProfile(binding, authorization) && authorization.expiresAt > Date.now() + 30_000) {
    return { origin: binding.origin, accessToken: authorization.tokens.access_token };
  }

  const scope = activeOwnerScopeKey();
  if (!refreshPending) {
    const saved = authorization && matchesAlbertProfile(binding, authorization)
      ? { ...binding, refreshToken: authorization.tokens.refresh_token, scope: authorization.tokens.scope }
      : readAlbertGrant(binding);
    if (!saved) return null;
    // The server rotates refresh tokens. Consume the saved token before sending
    // it so an interrupted or ambiguous request cannot replay it after restart.
    clearAlbertAuthorization();
    const result = exchangeAlbertTokens(binding.origin, {
      client_id: clientId, grant_type: 'refresh_token', refresh_token: saved.refreshToken,
    }).then((tokens) => {
      if (activeOwnerScopeKey() !== scope || isAppSessionBoundaryPending()) return null;
      rememberAlbertAuthorization(binding, tokens);
      return tokens;
    }).catch((error: unknown) => {
      // A DNS failure or refused connection guarantees the endpoint could not
      // receive this token. Other transport failures may follow a rotation.
      const code = (error as { cause?: { code?: string } } | null)?.cause?.code;
      if ((code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ECONNREFUSED') &&
          activeOwnerScopeKey() === scope && !isAppSessionBoundaryPending() &&
          albertOAuthSecret.write(JSON.stringify(saved))) throw error;
      return null;
    }).finally(() => { refreshPending = null; });
    refreshPending = { owner: scope, scope: saved.scope, result };
  }
  if (refreshPending.owner !== scope) return null;
  const tokens = await refreshPending.result;
  return tokens && activeOwnerScopeKey() === scope && !isAppSessionBoundaryPending()
    ? { origin: binding.origin, accessToken: tokens.access_token } : null;
}

function permitsAlbertTelemetry(scope: unknown): boolean {
  if (typeof scope !== 'string') return false;
  const values = scope.split(/\s+/);
  return values.includes('device:bind') && values.includes('session:report');
}

export async function getAlbertTelemetryAuthorization() {
  const binding = activeAlbertProfile();
  if (!binding) return null;
  const scope = authorization && matchesAlbertProfile(binding, authorization)
    ? authorization.tokens.scope : (refreshPending?.owner === activeOwnerScopeKey() ? refreshPending.scope : readAlbertGrant(binding)?.scope);
  if (!permitsAlbertTelemetry(scope)) return null;
  const access = await getAlbertAuthorization();
  const current = authorization;
  if (!access || !current || !matchesAlbertProfile(binding, current) ||
      current.tokens.access_token !== access.accessToken || !permitsAlbertTelemetry(current.tokens.scope) ||
      typeof current.tokens.grant_id !== 'string' || !uuid.test(current.tokens.grant_id)) return null;
  return { ...binding, accessToken: access.accessToken, grantId: current.tokens.grant_id, expiresAt: current.expiresAt };
}

function readAlbertProfileBinding(): AlbertProfileBinding | null {
  const saved = readAtomicFileSync(userDataPath(profileBindingFile));
  if (saved === null) return null;
  const data = JSON.parse(saved) as Partial<AlbertProfileBinding> | null;
  const origin = parseAlbertServerUrl(data?.origin);
  if (!origin || typeof data?.accountId !== 'string' || !uuid.test(data.accountId) ||
      typeof data.machineId !== 'string' || !uuid.test(data.machineId)) {
    throw new Error(`Invalid ${BRAND_NAME} local profile binding`);
  }
  return { origin, accountId: data.accountId, machineId: data.machineId };
}

export function getAlbertServerUrl(): string | null {
  return readAlbertProfileBinding()?.origin ?? null;
}

export function isAlbertLoginEnabled(): boolean {
  return app.isPackaged || (process.env.VITE_ALBERT_DEV === '1' &&
    process.env.XDT_ISOLATED === '1' && process.env.XDT_ISOLATED_NAME === 'aibert-mvp');
}

async function request<T>(origin: string, path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(origin + path, {
    ...options, redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`${BRAND_NAME} request failed (HTTP ${response.status})`);
  return (response.status === 204 ? undefined : await response.json()) as T;
}

async function exchangeAlbertTokens(origin: string, params: Record<string, string>): Promise<AlbertTokens> {
  const tokens = await request<AlbertTokens>(origin, '/oauth/token', {
    method: 'POST', body: new URLSearchParams(params),
  });
  if (typeof tokens?.access_token !== 'string' || !tokens.access_token ||
      typeof tokens.refresh_token !== 'string' || !tokens.refresh_token ||
      !Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0) {
    throw new Error(`Invalid ${BRAND_NAME} authorization response`);
  }
  return tokens;
}

async function authorizeInBrowser(origin: string): Promise<AlbertTokens> {
  const metadata = await request<{
    issuer: string; authorization_endpoint: string; token_endpoint: string;
  }>(origin, '/.well-known/oauth-authorization-server');
  const authorizationUrl = origin + '/oauth/authorize';
  if (parseAlbertServerUrl(metadata?.issuer) !== origin ||
    new URL(metadata.authorization_endpoint).href !== authorizationUrl ||
    new URL(metadata.token_endpoint).href !== origin + '/oauth/token') {
    throw new Error(`${BRAND_NAME} OAuth issuer does not match the entered server address`);
  }

  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const callbackPath = '/oauth/callback';
  const callback = Promise.withResolvers<string>();
  let host: string;
  const server = createServer({ headersTimeout: 5_000, maxHeaderSize: 8_192 }, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const url = new URL('http://127.0.0.1' + (req.url?.startsWith('/') ? req.url : '/'));
    const [returnedState, duplicate] = url.searchParams.getAll('state');
    const matchesState = returnedState !== undefined && /^[\w-]{43}$/.test(returnedState) && duplicate === undefined &&
      timingSafeEqual(Buffer.from(returnedState), Buffer.from(state));
    if (req.method !== 'GET' || req.headers.host !== host || url.pathname !== callbackPath || !matchesState) {
      res.writeHead(400).end('Invalid authorization response');
      return;
    }
    const [code, duplicateCode] = url.searchParams.getAll('code');
    if (!code || duplicateCode !== undefined || code.length > 1024 || url.searchParams.has('error')) {
      const message = `${BRAND_NAME} authorization was not completed`;
      res.writeHead(400).end(message);
      callback.reject(new Error(message));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
      .end(`${BRAND_NAME} sign-in complete. You can close this tab.`);
    callback.resolve(code);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const redirect = `http://${host}${callbackPath}`;
  const query = new URLSearchParams({
    client_id: clientId, response_type: 'code', redirect_uri: redirect,
    scope: 'device:bind session:report', state, code_challenge: challenge, code_challenge_method: 'S256',
  });
  const timeout = setTimeout(() => callback.reject(new Error(`${BRAND_NAME} authorization timed out`)), 120_000);
  try {
    const [code] = await Promise.all([callback.promise, shell.openExternal(`${authorizationUrl}?${query}`)]);
    return await exchangeAlbertTokens(origin, {
      client_id: clientId, grant_type: 'authorization_code', redirect_uri: redirect,
      code_verifier: verifier, code,
    });
  } finally {
    clearTimeout(timeout);
    server.close();
    server.closeAllConnections();
  }
}

export async function connectAlbertModel(origin: string) {
  const profile = readAlbertProfileBinding();
  if (profile && profile.origin !== origin) {
    throw new Error(`This local profile is linked to another ${BRAND_NAME} server`);
  }
  const tokens = await authorizeInBrowser(origin);
  const headers = { Authorization: `Bearer ${tokens.access_token}` };
  const account = await request<{ id: string }>(origin, '/api/v1/me', { headers });
  if (!uuid.test(account?.id)) throw new Error(`Missing ${BRAND_NAME} account`);
  if (profile && profile.accountId !== account.id) {
    throw new Error(`This local profile is linked to another ${BRAND_NAME} account`);
  }
  const binding = profile ?? { origin, accountId: account.id, machineId: randomUUID() };
  const catalog = await request<{
    models: Array<{ id: string; display_name: string; kind: string; protocol: string }>;
  }>(origin, '/api/v1/models?page=1&page_size=100', { headers });
  const model = catalog.models.find((entry) => uuid.test(entry.id) && entry.kind === 'text' &&
    (entry.protocol === 'openai_chat_completions' || entry.protocol === 'openai_responses'));
  if (!model) throw new Error(`No compatible ${BRAND_NAME} text model is available to this account`);
  const modelName = model.display_name === 'Cindy local fixture'
    ? `${BRAND_NAME} local fixture`
    : model.display_name || BRAND_NAME;

  const key = await request<{ id: string; api_key: string }>(origin, '/api/v1/api-keys', {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: `${BRAND_NAME} Desktop`, scopes: ['model:invoke'] }),
  });
  if (!uuid.test(key?.id) || typeof key.api_key !== 'string' || !key.api_key) {
    throw new Error(`Missing ${BRAND_NAME} model key`);
  }
  const config: CustomProviderConfig = {
    id: 'aibertai-dev',
    name: BRAND_NAME,
    runtimes: {
      pi: {
        baseUrl: origin + '/v1',
        wireProtocol: model.protocol === 'openai_responses' ? 'openai-responses' : 'openai-chat',
        models: [{ id: model.id, name: modelName, nameExplicit: true }],
      },
    },
  };
  return {
    config,
    keys: { pi: key.api_key },
    rememberAuthorization: () => rememberAlbertAuthorization(binding, tokens),
    bindLocalProfile: () => {
      if (!profile) {
        atomicWriteFileSync(userDataPath(profileBindingFile), JSON.stringify(binding));
      }
    },
    registerClient: () => request<unknown>(origin, `/api/v1/endpoints/${binding.machineId}`, {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        device_name: `${BRAND_NAME} Desktop`,
        platform: process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform,
        os_version: process.getSystemVersion(),
        arch: process.arch,
        client_version: app.getVersion(),
        client_type: 'desktop',
        client_name: BRAND_NAME,
      }),
    }),
    revoke: () => request<void>(origin, '/api/v1/api-keys/' + key.id, { method: 'DELETE', headers }),
  };
}
