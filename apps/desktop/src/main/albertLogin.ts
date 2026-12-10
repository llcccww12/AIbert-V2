import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { type AddressInfo } from 'node:net';
import { app, shell } from 'electron';
import type { CustomProviderConfig, PiReasoningEffort, ProviderRuntimeModelConfig } from '@aibert/model-providers';
import { BRAND_NAME } from '@aibert/maker-shared/branding';
import { throwIpcError } from './utils/ipcValidate';
import type { AlbertAccountProfile } from '../shared/albertAccountProfile';
import { modelBrand } from '../shared/modelBrand';
import { createIpcError } from '../shared/ipc-errors';
import { ALBERT_SERVER_MODEL_PROVIDER_ID, DEFAULT_ALBERT_SERVER_URL, parseAlbertServerUrl } from '../shared/albertServerUrl';
import { userDataPath } from './userDataPath';
import { atomicWriteFileSync, readAtomicFileSync } from './utils/atomicWriteFile';
import { activeOwnerScopeKey, getActiveAppSession, isAlbertLocalOwnerId, isAppSessionBoundaryPending, LOCAL_DATA_OWNER_ID } from './appSessionState';
import { albertDeviceIdentitySecret, albertOAuthSecret, publishAlbertAuthState } from './authManager';

import { parseAvatarAction, validateAvatarUpload, type ProfileEditDeps } from './profileEdit';

const clientId = 'monkeyai-desktop';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const profileBindingFile = 'aibert-server.json';
const browserAuthorizationTimeoutMs = 10 * 60_000;

interface AlbertProfileBinding {
  origin: string;
  accountId: string;
  machineId: string;
  legacyOwnerId?: string | null;
  profile?: AlbertAccountProfile;
}

interface AlbertAccount {
  id: string;
  name: string;
  email: string;
  avatar_url?: string;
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
let verifiedOwnerId: string | null = null;
let refreshPending: {
  owner: string;
  grant: SavedAlbertGrant;
  result: Promise<AlbertTokens | null>;
} | null = null;

function albertOwnerId(origin: string, accountId: string): string {
  return 'albert-' + createHash('sha256').update(JSON.stringify([origin, accountId])).digest('hex');
}

function profileOwnerId(binding: Pick<AlbertProfileBinding, 'origin' | 'accountId' | 'legacyOwnerId'>): string {
  const ownerId = albertOwnerId(binding.origin, binding.accountId);
  return binding.legacyOwnerId === ownerId ? LOCAL_DATA_OWNER_ID : ownerId;
}

function activeAlbertProfile(): AlbertProfileBinding | null {
  const session = getActiveAppSession();
  if (session.mode !== 'local' || isAppSessionBoundaryPending()) return null;
  const binding = readAlbertProfileBinding();
  return binding && profileOwnerId(binding) === session.dataOwnerId ? binding : null;
}

export function isAlbertWorkspaceAuthorized(): boolean {
  const session = getActiveAppSession();
  return session.mode === 'local' && verifiedOwnerId !== null && verifiedOwnerId === session.dataOwnerId &&
    !isAppSessionBoundaryPending();
}

function closeAlbertWorkspace(): void {
  if (verifiedOwnerId === null) return;
  verifiedOwnerId = null;
  publishAlbertAuthState();
}

export async function restoreAlbertSignIn(): Promise<boolean> {
  if (isAlbertWorkspaceAuthorized()) return true;
  const owner = activeOwnerScopeKey();
  const binding = activeAlbertProfile();
  if (!binding || !await getAlbertAuthorization() || activeOwnerScopeKey() !== owner ||
      !matchesAlbertProfile(binding, activeAlbertProfile())) return false;
  verifiedOwnerId = profileOwnerId(binding);
  return true;
}

function matchesAlbertProfile(binding: AlbertProfileBinding, other: Partial<AlbertProfileBinding> | null): boolean {
  return other?.origin === binding.origin && other.accountId === binding.accountId && other.machineId === binding.machineId;
}

function readAlbertGrant(binding: AlbertProfileBinding): SavedAlbertGrant | null {
  const raw = albertOAuthSecret.read(profileOwnerId(binding));
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as Partial<SavedAlbertGrant> | null;
    return matchesAlbertProfile(binding, saved) && typeof saved?.refreshToken === 'string' && saved.refreshToken
      ? { ...binding, refreshToken: saved.refreshToken, scope: saved.scope } : null;
  } catch {
    return null;
  }
}

function storeAlbertAuthorization(binding: AlbertProfileBinding, tokens: AlbertTokens): void {
  if (!albertOAuthSecret.write(JSON.stringify({ ...binding, refreshToken: tokens.refresh_token, scope: tokens.scope }), profileOwnerId(binding))) {
    throw new Error(`Could not save ${BRAND_NAME} authorization`);
  }
}

function activateAlbertAuthorization(binding: AlbertProfileBinding, tokens: AlbertTokens): void {
  authorization = { ...binding, tokens, expiresAt: Date.now() + tokens.expires_in * 1000 };
}

export function clearAlbertAuthorization(accessToken?: string): void {
  if (accessToken && authorization?.tokens.access_token !== accessToken) return;
  const binding = authorization ?? readAlbertProfileBinding();
  if (binding) albertOAuthSecret.remove(profileOwnerId(binding));
  authorization = null;
  refreshPending = null;
  closeAlbertWorkspace();
}

export async function revokeAlbertAuthorization(): Promise<void> {
  const binding = activeAlbertProfile();
  if (!binding) return;
  const owner = activeOwnerScopeKey();
  // Rotated tokens still identify the same grant at the server.
  const refreshToken = matchesAlbertProfile(binding, authorization)
    ? authorization?.tokens.refresh_token
    : readAlbertGrant(binding)?.refreshToken ?? (refreshPending?.owner === owner &&
      matchesAlbertProfile(binding, refreshPending.grant) ? refreshPending.grant.refreshToken : undefined);
  if (refreshToken) {
    try {
      const response = await fetch(binding.origin + '/oauth/revoke', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
        body: new URLSearchParams({ client_id: clientId, token: refreshToken, token_type_hint: 'refresh_token' }),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error('Revocation was rejected');
    } catch {
      throwIpcError('CONNECTION_FAILED', 'Could not revoke the server authorization');
    }
  }
  if (activeOwnerScopeKey() !== owner || !matchesAlbertProfile(binding, activeAlbertProfile())) {
    throwIpcError('PRECONDITION_FAILED', 'Account changed while signing out');
  }
  refreshPending = null;
  clearAlbertAuthorization();
}

export function hasAlbertAuthorization(): boolean {
  const binding = activeAlbertProfile();
  return Boolean(binding && (matchesAlbertProfile(binding, authorization) ||
    (refreshPending?.owner === activeOwnerScopeKey() && matchesAlbertProfile(binding, refreshPending.grant)) ||
    readAlbertGrant(binding)));
}

export function getAlbertSharingIdentity() {
  const binding = activeAlbertProfile();
  return binding && hasAlbertAuthorization() ? {
    origin: binding.origin, accountId: binding.accountId, machineId: binding.machineId,
  } : null;
}

export function getAlbertAccountScope(): string | null {
  const binding = activeAlbertProfile();
  return binding
    ? JSON.stringify([activeOwnerScopeKey(), binding.origin, binding.accountId, binding.machineId]) : null;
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
    albertOAuthSecret.remove(profileOwnerId(binding));
    authorization = null;
    const result: Promise<AlbertTokens | null> = exchangeAlbertTokens(binding.origin, {
      client_id: clientId, grant_type: 'refresh_token', refresh_token: saved.refreshToken,
    }).then((tokens) => {
      if (refreshPending?.result !== result || activeOwnerScopeKey() !== scope ||
          !matchesAlbertProfile(binding, activeAlbertProfile()) || authorization) return null;
      storeAlbertAuthorization(binding, tokens);
      activateAlbertAuthorization(binding, tokens);
      return tokens;
    }).catch((error: unknown) => {
      // A DNS failure or refused connection guarantees the endpoint could not
      // receive this token. Other transport failures may follow a rotation.
      const code = (error as { cause?: { code?: string } } | null)?.cause?.code;
      if (refreshPending?.result !== result || activeOwnerScopeKey() !== scope ||
          !matchesAlbertProfile(binding, activeAlbertProfile()) || authorization) return null;
      if ((code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ECONNREFUSED') &&
          albertOAuthSecret.write(JSON.stringify(saved), profileOwnerId(binding))) throw error;
      closeAlbertWorkspace();
      return null;
    }).finally(() => {
      if (refreshPending?.result === result) refreshPending = null;
    });
    refreshPending = { owner: scope, grant: saved, result };
  }
  if (refreshPending.owner !== scope || !matchesAlbertProfile(binding, refreshPending.grant)) return null;
  const tokens = await refreshPending.result;
  return tokens && authorization?.tokens === tokens && activeOwnerScopeKey() === scope &&
    matchesAlbertProfile(binding, activeAlbertProfile())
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
    ? authorization.tokens.scope : (refreshPending?.owner === activeOwnerScopeKey() &&
      matchesAlbertProfile(binding, refreshPending.grant) ? refreshPending.grant.scope : readAlbertGrant(binding)?.scope);
  if (!permitsAlbertTelemetry(scope)) return null;
  const access = await getAlbertAuthorization();
  const current = authorization;
  if (!access || !current || !matchesAlbertProfile(binding, current) ||
      current.tokens.access_token !== access.accessToken || !permitsAlbertTelemetry(current.tokens.scope) ||
      typeof current.tokens.grant_id !== 'string' || !uuid.test(current.tokens.grant_id)) return null;
  return {
    origin: binding.origin, accountId: binding.accountId, machineId: binding.machineId,
    dataOwnerId: profileOwnerId(binding), accessToken: access.accessToken,
    grantId: current.tokens.grant_id, expiresAt: current.expiresAt,
  };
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
  const accountId = data.accountId;
  const legacyOwnerId = data.legacyOwnerId === undefined ? albertOwnerId(origin, accountId) : data.legacyOwnerId;
  return { origin, accountId, machineId: data.machineId, legacyOwnerId: isAlbertLocalOwnerId(legacyOwnerId) ? legacyOwnerId : null };
}

function saveAlbertProfile(binding: AlbertProfileBinding, account: AlbertAccount): AlbertAccountProfile {
  if (account?.id !== binding.accountId ||
      typeof account.name !== 'string' || typeof account.email !== 'string') {
    throw new Error(`Invalid ${BRAND_NAME} account profile`);
  }
  let avatar: string | null = null;
  if (typeof account.avatar_url === 'string' && account.avatar_url) {
    const url = URL.parse(account.avatar_url, binding.origin);
    if (url?.origin === binding.origin && !url.username && !url.password) avatar = url.href;
  }
  const profile = { id: account.id, name: account.name, email: account.email, avatar };
  atomicWriteFileSync(userDataPath(profileBindingFile), JSON.stringify({ ...binding, profile }));
  return profile;
}

export async function getAlbertAccountProfile(): Promise<AlbertAccountProfile | null> {
  const binding = activeAlbertProfile();
  if (!binding || !hasAlbertAuthorization()) return null;
  const raw = readAtomicFileSync(userDataPath(profileBindingFile));
  const cached = raw && (JSON.parse(raw) as AlbertProfileBinding).profile;
  if (cached && cached.id === binding.accountId) return cached;

  // Older installs have a saved grant but no copy of the account presentation.
  const scope = activeOwnerScopeKey();
  const access = await getAlbertAuthorization();
  if (!access) return null;
  const account = await request<AlbertAccount>(access.origin, '/api/v1/me', {
    headers: { Authorization: `Bearer ${access.accessToken}` },
  });
  return scope === activeOwnerScopeKey() && matchesAlbertProfile(binding, activeAlbertProfile()) &&
    authorization?.tokens.access_token === access.accessToken
    ? saveAlbertProfile(binding, account) : null;
}

export async function updateAlbertAvatar(value: unknown, decode: ProfileEditDeps['decodeAvatarImage']) {
  const avatar = parseAvatarAction(value);
  if (!avatar || avatar.type === 'keep') throwIpcError('INVALID_PARAMS', 'Invalid avatar action');
  if (avatar.type === 'set') validateAvatarUpload(avatar, decode);
  const binding = activeAlbertProfile();
  const scope = activeOwnerScopeKey();
  const access = await getAlbertAuthorization();
  if (!binding || !access || scope !== activeOwnerScopeKey() ||
      !matchesAlbertProfile(binding, activeAlbertProfile()) || access.origin !== binding.origin) {
    throwIpcError('PRECONDITION_FAILED', 'Sign in to update the avatar');
  }
  const headers = new Headers({ Authorization: `Bearer ${access.accessToken}` });
  if (avatar.type === 'set') headers.set('Content-Type', avatar.mimeType);
  const result = await request<{ user: AlbertAccount }>(binding.origin, '/api/v1/me/avatar', {
    method: avatar.type === 'set' ? 'PUT' : 'DELETE',
    headers,
    body: avatar.type === 'set' ? Uint8Array.from(avatar.data) : undefined,
  });
  if (scope !== activeOwnerScopeKey() || !matchesAlbertProfile(binding, activeAlbertProfile()) ||
      !hasAlbertAuthorization()) {
    throwIpcError('PRECONDITION_FAILED', 'Account changed while saving the avatar');
  }
  return saveAlbertProfile(binding, result.user);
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

function sendConnectPage(res: ServerResponse, language: string | undefined, boundOrigin: string | null, expiresAt: number, invalid = false) {
  const zh = /^zh(?:-|,|;|$)/i.test(language ?? '');
  // The saved origin already passed URL validation, but encode it for the HTML attribute.
  const nonce = randomBytes(16).toString('base64url');
  const address = (boundOrigin ?? DEFAULT_ALBERT_SERVER_URL).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  res.writeHead(invalid ? 400 : 200, {
    'Content-Type': 'text/html; charset=utf-8',
    // Keep the same-origin POST's Origin header without referring the backend to the loopback page.
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; form-action 'self' http: https:; frame-ancestors 'none'; base-uri 'none'`,
    'X-Content-Type-Options': 'nosniff',
  }).end(`<!doctype html>
<html lang="${zh ? 'zh' : 'en'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${zh ? '登录' : 'Sign in to'} ${BRAND_NAME}</title>
<style>
  :root{color-scheme:light dark;font-family:system-ui}
  body{margin:0;min-height:100svh;display:grid;place-items:center;background:Canvas;color:CanvasText;padding:1rem;box-sizing:border-box}
  main{box-sizing:border-box;width:min(100%,27rem);padding:2rem;border:1px solid color-mix(in srgb,CanvasText 16%,Canvas);border-radius:1rem}
  h1{font-size:1.5rem;margin:0 0 1.5rem}
  label{display:block;font-weight:600;margin-bottom:.5rem}
  input,button{font:inherit;box-sizing:border-box;width:100%;padding:.7rem .85rem;border-radius:.5rem;border:1px solid color-mix(in srgb,CanvasText 30%,Canvas)}
  input{background:Field;color:FieldText}
  button{margin-top:1rem;background:CanvasText;color:Canvas;cursor:pointer}
</style>
<main><h1>${zh ? '登录' : 'Sign in to'} ${BRAND_NAME}</h1>
<form method="post">
<label for="server">${zh ? '服务器地址' : 'Server address'}</label>
<input id="server" name="server" type="url" required maxlength="2048" value="${address}" placeholder="https://your-server.example.com" autofocus>
${invalid ? `<p role="alert">${zh ? `无法连接 ${BRAND_NAME} 服务，请检查地址后重试。` : `Could not connect to ${BRAND_NAME}. Check the server address and try again.`}</p>` : ''}
<button>${zh ? '继续' : 'Continue'}</button>
</form>
<p id="expired" role="alert" hidden>${zh ? `登录已超时，请返回 ${BRAND_NAME} 桌面应用重新登录。` : `Sign-in timed out. Return to the ${BRAND_NAME} desktop app and try again.`}</p>
<script nonce="${nonce}">
  const expiresAt = ${expiresAt};
  function showTimeout() {
    if (Date.now() < expiresAt) return;
    document.querySelector('form').hidden = true;
    document.getElementById('expired').hidden = false;
  }
  setTimeout(showTimeout, Math.max(0, expiresAt - Date.now()));
  document.addEventListener('visibilitychange', showTimeout);
  window.addEventListener('pageshow', showTimeout);
</script></main></html>`);
}

async function readConnectAddress(req: IncomingMessage): Promise<string | null> {
  if (!req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) return null;
  let input = '';
  for await (const chunk of req) {
    input += chunk;
    if (input.length > 8192) return null;
  }
  const addresses = new URLSearchParams(input).getAll('server');
  return addresses.length === 1 ? parseAlbertServerUrl(addresses[0]) : null;
}

export async function authorizeInBrowser(
  boundOrigin: string | null,
  openBrowser = (url: string) => shell.openExternal(url),
): Promise<{ origin: string; tokens: AlbertTokens }> {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const callbackPath = '/oauth/callback';
  const connectPath = `/connect/${randomBytes(24).toString('base64url')}`;
  const callback = Promise.withResolvers<{ origin: string; tokens: AlbertTokens }>();
  let host: string;
  let origin: string | null = null;
  let submitting = false;
  let redeemed = false;
  let closed = false;
  let authorizationUrl: string;
  let expiresAt: number;
  const server = createServer({ headersTimeout: 5_000, requestTimeout: 10_000, maxHeaderSize: 8_192 }, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const url = new URL('http://127.0.0.1' + (req.url?.startsWith('/') ? req.url : '/'));
    if (req.headers.host !== host) {
      res.writeHead(400).end('Invalid authorization response');
      return;
    }
    if (url.pathname === connectPath) {
      const language = req.headers['accept-language'];
      if (req.method === 'GET') {
        sendConnectPage(res, language, boundOrigin, expiresAt);
      } else if (req.method === 'POST' && req.headers.origin === `http://${host}` && !submitting && !origin) {
        submitting = true;
        void (async () => {
          let chosen: string | null = null;
          try {
            chosen = await readConnectAddress(req);
            if (!chosen) {
              sendConnectPage(res, language, boundOrigin, expiresAt, true);
              return;
            }
            const metadata = await request<{
              issuer: string; authorization_endpoint: string; token_endpoint: string;
            }>(chosen, '/.well-known/oauth-authorization-server');
            if (parseAlbertServerUrl(metadata?.issuer) !== chosen ||
                URL.parse(metadata.authorization_endpoint)?.href !== chosen + '/oauth/authorize' ||
                URL.parse(metadata.token_endpoint)?.href !== chosen + '/oauth/token') {
              sendConnectPage(res, language, chosen, expiresAt, true);
              return;
            }
            if (closed || res.destroyed) return;
            origin = chosen;
            res.writeHead(303, { Location: chosen + authorizationUrl }).end();
          } catch {
            if (!res.destroyed) sendConnectPage(res, language, chosen ?? boundOrigin, expiresAt, true);
          } finally {
            submitting = false;
          }
        })();
      } else {
        res.writeHead(400).end('Invalid sign-in request');
      }
      return;
    }
    const [returnedState, duplicate] = url.searchParams.getAll('state');
    const matchesState = returnedState !== undefined && /^[\w-]{43}$/.test(returnedState) && duplicate === undefined &&
      timingSafeEqual(Buffer.from(returnedState), Buffer.from(state));
    if (req.method !== 'GET' || url.pathname !== callbackPath || !matchesState || !origin || redeemed) {
      res.writeHead(400).end('Invalid authorization response');
      return;
    }
    redeemed = true;
    const verifiedOrigin = origin;
    const [code, duplicateCode] = url.searchParams.getAll('code');
    if (!code || duplicateCode !== undefined || code.length > 1024 || url.searchParams.has('error')) {
      const message = `${BRAND_NAME} authorization was not completed`;
      res.writeHead(400).end(message);
      callback.reject(new Error(message));
      return;
    }
    void exchangeAlbertTokens(verifiedOrigin, {
      client_id: clientId, grant_type: 'authorization_code', redirect_uri: `http://${host}${callbackPath}`,
      code_verifier: verifier, code,
    }).then((tokens) => {
      const zh = /^zh(?:-|,|;|$)/i.test(req.headers['accept-language'] ?? '');
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(
        zh ? `${BRAND_NAME} 授权成功，可以返回桌面应用。` : `${BRAND_NAME} authorized. You can return to the desktop app.`
      );
      callback.resolve({ origin: verifiedOrigin, tokens });
    }).catch((error: unknown) => {
      res.writeHead(400).end(`${BRAND_NAME} authorization was not completed`);
      callback.reject(error);
    });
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
  authorizationUrl = `/oauth/authorize?${query}`;
  expiresAt = Date.now() + browserAuthorizationTimeoutMs;
  const timeout = setTimeout(() => {
    callback.reject(createIpcError('CONNECTION_TIMEOUT', `${BRAND_NAME} browser authorization timed out`));
  }, browserAuthorizationTimeoutMs);
  try {
    const [result] = await Promise.all([callback.promise, openBrowser(`http://${host}${connectPath}`)]);
    return result;
  } finally {
    closed = true;
    clearTimeout(timeout);
    server.close();
    server.closeIdleConnections();
  }
}

function readRegisteredMachineId(identity: Pick<AlbertProfileBinding, 'origin' | 'accountId'>, ownerId: string): string | null {
  const raw = albertDeviceIdentitySecret.read(ownerId);
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as Partial<AlbertProfileBinding> | null;
    return saved?.origin === identity.origin && saved.accountId === identity.accountId &&
      typeof saved.machineId === 'string' && uuid.test(saved.machineId) ? saved.machineId : null;
  } catch {
    return null;
  }
}

export async function connectAlbertModel(openBrowser?: (url: string) => Promise<void>) {
  const profile = readAlbertProfileBinding();
  const { origin, tokens } = await authorizeInBrowser(profile?.origin ?? null, openBrowser);
  const headers = { Authorization: `Bearer ${tokens.access_token}` };
  const account = await request<AlbertAccount>(origin, '/api/v1/me', { headers });
  if (typeof account?.id !== 'string' || !uuid.test(account.id) ||
      typeof account.name !== 'string' || typeof account.email !== 'string') {
    throw new Error(`Invalid ${BRAND_NAME} account profile`);
  }
  const identity = { origin, accountId: account.id, legacyOwnerId: profile?.legacyOwnerId ?? null };
  const dataOwnerId = profileOwnerId(identity);
  const machineId = profile?.origin === origin && profile.accountId === account.id
    ? profile.machineId : readRegisteredMachineId(identity, dataOwnerId) ?? randomUUID();
  const binding = { ...identity, machineId };
  return {
    dataOwnerId,
    rememberAuthorization: () => {
      const session = getActiveAppSession();
      if (session.mode !== 'local' || session.dataOwnerId !== dataOwnerId || isAppSessionBoundaryPending()) {
        throw new Error(`Account changed during ${BRAND_NAME} sign-in`);
      }
      storeAlbertAuthorization(binding, tokens);
      const saved = saveAlbertProfile(binding, account);
      activateAlbertAuthorization(binding, tokens);
      refreshPending = null;
      verifiedOwnerId = dataOwnerId;
      return saved;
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
  };
}

interface AlbertCatalogModel {
  id: string;
  display_name: string;
  model?: string;
  kind: string;
  ownership_type?: string;
  protocol: string;
  context_window_tokens?: number;
  max_output_tokens?: number;
  supports_vision?: boolean;
  supports_reasoning?: boolean;
  reasoning_efforts?: PiReasoningEffort[];
}

const albertEfforts: readonly PiReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

async function prepareAlbertModels(
  origin: string,
  headers: Record<string, string>,
  reuseKey: boolean,
  assertCurrent: () => void,
) {
  const models = new Map<string, ProviderRuntimeModelConfig>();
  const pageSize = 100;
  for (let page = 1; ; page++) {
    assertCurrent();
    const catalog = await request<{ models: AlbertCatalogModel[]; total_count?: number }>(
      origin, `/api/v1/models?page=${page}&page_size=${pageSize}`, { headers },
    );
    if (!Array.isArray(catalog.models) || catalog.models.length > pageSize) {
      throw new Error('Invalid enterprise model catalog');
    }
    for (const row of catalog.models) {
      if (row.kind !== 'text' || (row.ownership_type && row.ownership_type !== 'system') || !uuid.test(row.id) ||
          (row.protocol !== 'openai_chat_completions' && row.protocol !== 'openai_responses' && row.protocol !== 'anthropic')) continue;
      const anthropic = row.protocol === 'anthropic';
      const name = row.display_name === 'Cindy local fixture'
        ? `${BRAND_NAME} local fixture`
        : row.display_name?.trim() || BRAND_NAME;
      const resourceSuffix = `@${row.id}`;
      const upstreamModelId = typeof row.model === 'string' && row.model.endsWith(resourceSuffix)
        ? row.model.slice(0, -resourceSuffix.length).trim()
        : undefined;
      const icon = modelBrand({ id: upstreamModelId || name })?.logoKind;
      const reasoning = row.supports_reasoning === true;
      const levels = reasoning && Array.isArray(row.reasoning_efforts)
        ? albertEfforts.filter(level => row.reasoning_efforts?.includes(level))
        : [];
      models.set(row.id, {
        id: row.id, name, nameExplicit: true,
        ...(upstreamModelId ? { upstreamModelId } : {}),
        ...(icon ? { icon } : {}),
        piApi: anthropic ? 'anthropic-messages' : row.protocol === 'openai_responses' ? 'openai-responses' : 'openai-completions',
        ...(anthropic ? { route: { baseUrl: origin, wireProtocol: 'anthropic-messages' as const } } : {}),
        ...(row.context_window_tokens && Number.isSafeInteger(row.context_window_tokens) && row.context_window_tokens > 0
          ? { contextWindow: row.context_window_tokens } : {}),
        ...(row.max_output_tokens && Number.isSafeInteger(row.max_output_tokens) && row.max_output_tokens > 0
          ? { maxOutputTokens: row.max_output_tokens } : {}),
        supportsImageInput: row.supports_vision === true,
        reasoning,
        ...(levels.length ? { reasoningEfforts: levels } : reasoning
          ? { reasoningEfforts: ['low'], thinkingToggle: true } : {}),
      });
    }
    if (catalog.models.length < pageSize || (catalog.total_count !== undefined && page * pageSize >= catalog.total_count)) break;
    if (page >= 1000) throw new Error('Enterprise model catalog did not finish');
  }
  assertCurrent();
  const config: CustomProviderConfig = {
    id: ALBERT_SERVER_MODEL_PROVIDER_ID,
    name: BRAND_NAME,
    runtimes: { pi: { baseUrl: origin + '/v1', wireProtocol: 'openai-chat', models: [...models.values()] } },
  };
  const needsKey = models.size > 0 && !reuseKey;
  const key = needsKey
    ? await request<{ id: string; api_key: string }>(origin, '/api/v1/api-keys', {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: `${BRAND_NAME} Desktop`, scopes: ['model:invoke'] }),
      })
    : null;
  if (needsKey && (!key || !uuid.test(key.id) || typeof key.api_key !== 'string' || !key.api_key)) {
    throw new Error(`Missing ${BRAND_NAME} model key`);
  }
  const keys: Record<string, string> = key ? { pi: key.api_key } : {};
  return {
    config,
    keys,
    revoke: async () => {
      if (key) await request<void>(origin, '/api/v1/api-keys/' + key.id, { method: 'DELETE', headers });
    },
  };
}

export async function prepareAlbertModelsForAccount(reuseKey: boolean) {
  const scope = getAlbertAccountScope();
  const assertCurrent = () => {
    if (!scope || scope !== getAlbertAccountScope() || isAppSessionBoundaryPending()) {
      throw new Error('Enterprise account changed');
    }
  };
  const grant = await getAlbertAuthorization();
  assertCurrent();
  if (!grant) throw new Error('Enterprise authorization unavailable');
  return prepareAlbertModels(grant.origin, { Authorization: `Bearer ${grant.accessToken}` }, reuseKey, assertCurrent);
}
