import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { type AddressInfo } from 'node:net';
import { app, shell } from 'electron';
import { buildUserProvider, type CustomProviderConfig, type Provider, type ProviderRuntimeModelConfig } from '@aibert/model-providers';
import { BRAND_NAME } from '@aibert/maker-shared/branding';
import { throwIpcError } from './utils/ipcValidate';
import type { AlbertAccountProfile } from '../shared/albertAccountProfile';
import { createIpcError } from '../shared/ipc-errors';
import { parseAlbertServerUrl } from '../shared/albertServerUrl';
import { userDataPath } from './userDataPath';
import { atomicWriteFileSync, readAtomicFileSync } from './utils/atomicWriteFile';
import { activeOwnerScopeKey, getActiveAppSession, isAppSessionBoundaryPending } from './appSessionState';
import { albertOAuthSecret, publishAlbertAuthState } from './authManager';
import { clearAlbertWorkspace } from './albertWorkspace';
import { enterpriseModelEfforts } from './albertModelCatalog';

import { parseAvatarAction, validateAvatarUpload, type ProfileEditDeps } from './profileEdit';

const clientId = 'monkeyai-desktop';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const profileBindingFile = 'aibert-server.json';

interface AlbertProfileBinding {
  origin: string;
  accountId: string;
  machineId: string;
  alternateGrant?: boolean;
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

interface AlbertModelKey {
  id: string;
  api_key: string;
}

interface SavedAlbertGrant extends AlbertProfileBinding {
  refreshToken: string;
  scope?: string;
  modelKey?: AlbertModelKey;
}

let authorization: (AlbertProfileBinding & { tokens: AlbertTokens; expiresAt: number; owner: string; modelKey?: AlbertModelKey }) | null = null;
let refreshPending: {
  owner: string;
  grant: SavedAlbertGrant;
  result: Promise<AlbertTokens | null>;
} | null = null;

function activeAlbertProfile(): AlbertProfileBinding | null {
  return getActiveAppSession().mode === 'local' && !isAppSessionBoundaryPending()
    ? readAlbertProfileBinding()
    : null;
}

function matchesAlbertProfile(binding: AlbertProfileBinding, other: Partial<AlbertProfileBinding> | null): boolean {
  return other?.origin === binding.origin && other.accountId === binding.accountId && other.machineId === binding.machineId &&
    Boolean(other.alternateGrant) === Boolean(binding.alternateGrant);
}

function readAlbertStoredAuthorization(binding: AlbertProfileBinding): Partial<SavedAlbertGrant> | null {
  const raw = albertOAuthSecret.read(binding.alternateGrant);
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as Partial<SavedAlbertGrant> | null;
    return matchesAlbertProfile(binding, saved) ? saved : null;
  } catch {
    return null;
  }
}

function readAlbertGrant(binding: AlbertProfileBinding): SavedAlbertGrant | null {
  const saved = readAlbertStoredAuthorization(binding);
  return typeof saved?.refreshToken === 'string' && saved.refreshToken
    ? { ...binding, refreshToken: saved.refreshToken, scope: saved.scope,
        ...(validAlbertModelKey(saved.modelKey) ? { modelKey: saved.modelKey } : {}) } : null;
}

function validAlbertModelKey(key: AlbertModelKey | undefined): key is AlbertModelKey {
  return typeof key?.id === 'string' && uuid.test(key.id) && typeof key.api_key === 'string' && !!key.api_key.trim();
}

function storeAlbertAuthorization(binding: AlbertProfileBinding, tokens?: AlbertTokens, modelKey?: AlbertModelKey): void {
  if (!albertOAuthSecret.write(JSON.stringify({ origin: binding.origin, accountId: binding.accountId, machineId: binding.machineId, refreshToken: tokens?.refresh_token, scope: tokens?.scope, modelKey, alternateGrant: binding.alternateGrant }), binding.alternateGrant)) {
    throw new Error(`Could not save ${BRAND_NAME} authorization`);
  }
}

function rememberAlbertAuthorization(binding: AlbertProfileBinding, tokens: AlbertTokens, modelKey?: AlbertModelKey): void {
  storeAlbertAuthorization(binding, tokens, modelKey);
  activateAlbertAuthorization(binding, tokens, modelKey);
}

function activateAlbertAuthorization(binding: AlbertProfileBinding, tokens: AlbertTokens, modelKey?: AlbertModelKey): void {
  authorization = { ...binding, tokens, owner: activeOwnerScopeKey(), expiresAt: Date.now() + tokens.expires_in * 1000, modelKey };
}

function closeAlbertWorkspace(): void {
  if (clearAlbertWorkspace(activeOwnerScopeKey())) publishAlbertAuthState();
}

export function clearAlbertAuthorization(accessToken?: string): void {
  if (accessToken && authorization?.tokens.access_token !== accessToken) return;
  const previous = authorization;
  authorization = null;
  closeAlbertWorkspace();
  if (accessToken && previous?.modelKey) {
    // Keep only the bound key so the next real login can revoke it.
    storeAlbertAuthorization(previous, undefined, previous.modelKey);
  } else {
    albertOAuthSecret.remove((previous ?? readAlbertProfileBinding())?.alternateGrant);
  }
}

export async function revokeAlbertAuthorization(): Promise<void> {
  const binding = activeAlbertProfile();
  if (!binding) return;
  const owner = activeOwnerScopeKey();
  const modelKey = matchesAlbertProfile(binding, authorization) ? authorization?.modelKey
    : readAlbertGrant(binding)?.modelKey ?? refreshPending?.grant.modelKey;
  closeAlbertWorkspace();
  if (modelKey) {
    const access = await getAlbertAuthorization();
    if (!access || activeOwnerScopeKey() !== owner || !matchesAlbertProfile(binding, activeAlbertProfile())) {
      throwIpcError('PRECONDITION_FAILED', 'The enterprise session changed while signing out');
    }
    await revokeAlbertModelKey(access.origin, access.accessToken, modelKey.id);
    if (authorization && matchesAlbertProfile(binding, authorization) && activeOwnerScopeKey() === owner) {
      storeAlbertAuthorization(binding, authorization.tokens);
      authorization.modelKey = undefined;
    }
  }
  // Rotated tokens still identify the same grant at the server.
  const refreshToken = matchesAlbertProfile(binding, authorization)
    ? authorization?.tokens.refresh_token
    : readAlbertGrant(binding)?.refreshToken ?? (refreshPending?.owner === owner &&
      matchesAlbertProfile(binding, refreshPending.grant) ? refreshPending.grant.refreshToken : undefined);
  if (refreshToken) await revokeAlbertGrant(binding.origin, refreshToken);
  if (activeOwnerScopeKey() !== owner || !matchesAlbertProfile(binding, activeAlbertProfile())) {
    throwIpcError('PRECONDITION_FAILED', 'Account changed while signing out');
  }
  refreshPending = null;
  clearAlbertAuthorization();
}

async function revokeAlbertGrant(origin: string, refreshToken: string): Promise<void> {
  try {
    const response = await fetch(origin + '/oauth/revoke', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({ client_id: clientId, token: refreshToken, token_type_hint: 'refresh_token' }),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error('Revocation was rejected');
  } catch {
    throwIpcError('CONNECTION_FAILED', 'Could not revoke the server authorization');
  }
}

export function hasAlbertAuthorization(): boolean {
  const binding = activeAlbertProfile();
  return Boolean(binding && (matchesAlbertProfile(binding, authorization) ||
    (refreshPending?.owner === activeOwnerScopeKey() && matchesAlbertProfile(binding, refreshPending.grant)) ||
    readAlbertGrant(binding)));
}

export function getAlbertSharingIdentity() {
  const binding = activeAlbertProfile();
  return binding && hasAlbertAuthorization() ? binding : null;
}

export function getAlbertAccountScope(): string | null {
  const binding = activeAlbertProfile();
  return binding
    ? JSON.stringify([activeOwnerScopeKey(), binding.origin, binding.accountId, binding.machineId]) : null;
}

export async function getAlbertAuthorization(): Promise<{ origin: string; accessToken: string } | null> {
  const binding = activeAlbertProfile();
  if (!binding) return null;
  if (authorization && authorization.owner === activeOwnerScopeKey() &&
      matchesAlbertProfile(binding, authorization) && authorization.expiresAt > Date.now() + 30_000) {
    return { origin: binding.origin, accessToken: authorization.tokens.access_token };
  }

  const scope = activeOwnerScopeKey();
  if (!refreshPending) {
    const saved = authorization && matchesAlbertProfile(binding, authorization)
      ? { ...binding, refreshToken: authorization.tokens.refresh_token, scope: authorization.tokens.scope, modelKey: authorization.modelKey }
      : readAlbertGrant(binding);
    if (!saved) return null;
    // The server rotates refresh tokens. Consume the saved token before sending
    // it so an interrupted or ambiguous request cannot replay it after restart.
    if (saved.modelKey) storeAlbertAuthorization(binding, undefined, saved.modelKey);
    else albertOAuthSecret.remove(binding.alternateGrant);
    authorization = null;
    const result: Promise<AlbertTokens | null> = exchangeAlbertTokens(binding.origin, {
      client_id: clientId, grant_type: 'refresh_token', refresh_token: saved.refreshToken,
    }).then((tokens) => {
      if (refreshPending?.result !== result || activeOwnerScopeKey() !== scope ||
          !matchesAlbertProfile(binding, activeAlbertProfile()) || authorization) return null;
      rememberAlbertAuthorization(binding, tokens, saved.modelKey);
      return tokens;
    }).catch((error: unknown) => {
      // A DNS failure or refused connection guarantees the endpoint could not
      // receive this token. Other transport failures may follow a rotation.
      const code = (error as { cause?: { code?: string } } | null)?.cause?.code;
      if (refreshPending?.result !== result || activeOwnerScopeKey() !== scope ||
          !matchesAlbertProfile(binding, readAlbertProfileBinding()) || authorization) return null;
      if ((code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ECONNREFUSED') &&
          albertOAuthSecret.write(JSON.stringify(saved), binding.alternateGrant)) throw error;
      const status = (error as { status?: number } | null)?.status;
      if (status === 400 || status === 401 || status === 403) closeAlbertWorkspace();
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
  return { origin, accountId: data.accountId, machineId: data.machineId,
    ...(typeof data.alternateGrant === 'boolean' ? { alternateGrant: data.alternateGrant } : {}) };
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
  if (!response.ok) {
    throw Object.assign(new Error(`${BRAND_NAME} request failed (HTTP ${response.status})`), { status: response.status });
  }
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

function sendConnectPage(res: ServerResponse, language: string | undefined, addressValue: string | null, editable: boolean, cancelPath: string, invalid = false, changingServer = false) {
  const zh = /^zh(?:-|,|;|$)/i.test(language ?? '');
  // The saved origin already passed URL validation, but encode it for the HTML attribute.
  const address = (addressValue ?? '').replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  res.writeHead(invalid ? 400 : 200, {
    'Content-Type': 'text/html; charset=utf-8',
    // Keep the same-origin POST's Origin header without referring the backend to the loopback page.
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' http: https:; frame-ancestors 'none'; base-uri 'none'",
    'X-Content-Type-Options': 'nosniff',
  }).end(`<!doctype html>
<html lang="${zh ? 'zh' : 'en'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${changingServer ? (zh ? '更换服务器地址' : 'Change server address') : `${zh ? '登录' : 'Sign in to'} ${BRAND_NAME}`}</title>
<style>
  :root{color-scheme:light dark;font:16px system-ui}
  body{margin:0;min-height:100svh;display:grid;place-items:center;background:Canvas;color:CanvasText;padding:1rem;box-sizing:border-box}
  main{box-sizing:border-box;width:min(100%,27rem);padding:2rem;border:1px solid color-mix(in srgb,CanvasText 16%,Canvas);border-radius:1rem}
  h1{font-size:1.5rem;margin:0 0 1.5rem}
  label{display:block;font-weight:600;margin-bottom:.5rem}
  input,button{font:inherit;box-sizing:border-box;width:100%;padding:.7rem .85rem;border-radius:.5rem;border:1px solid color-mix(in srgb,CanvasText 30%,Canvas)}
  input{background:Field;color:FieldText}
  button{margin-top:1rem;background:CanvasText;color:Canvas;cursor:pointer}
  .cancel{background:Canvas;color:CanvasText}
</style>
<main><h1>${changingServer ? (zh ? '更换服务器地址' : 'Change server address') : `${zh ? '登录' : 'Sign in to'} ${BRAND_NAME}`}</h1>
<form method="post">
<label for="server">${zh ? '服务器地址' : 'Server address'}</label>
<input id="server" name="server" type="url" required maxlength="2048" value="${address}" placeholder="https://your-server.example.com"${editable ? ' autofocus' : ' readonly'}>
${addressValue && editable ? `<p>${zh ? '可修改地址，并在新服务器上使用同一企业账号重新登录。' : 'You can edit the address and sign in to the new server with the same enterprise account.'}</p>` : ''}
${invalid ? `<p role="alert">${zh ? `无法连接 ${BRAND_NAME} 服务，请检查地址后重试。` : `Could not connect to ${BRAND_NAME}. Check the server address and try again.`}</p>` : ''}
<button>${zh ? '继续' : 'Continue'}</button>
</form>
<form method="post" action="${cancelPath}"><button class="cancel">${zh ? '取消' : 'Cancel'}</button></form>
</main></html>`);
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
  addressMode: 'fixed' | 'editable' | 'change' = 'fixed',
): Promise<{ origin: string; tokens: AlbertTokens }> {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const callbackPath = '/oauth/callback';
  const connectPath = `/connect/${randomBytes(24).toString('base64url')}`;
  const cancelPath = connectPath + '/cancel';
  const renderForm = (res: ServerResponse, lang: string | undefined, address: string | null, invalid = false) =>
    sendConnectPage(res, lang, address, !boundOrigin || addressMode !== 'fixed', cancelPath, invalid, addressMode === 'change');
  const callback = Promise.withResolvers<{ origin: string; tokens: AlbertTokens }>();
  let host: string;
  let origin: string | null = null;
  let submitting = false;
  let redeemed = false;
  let closed = false;
  let authorizationUrl: string;
  const server = createServer({ headersTimeout: 5_000, requestTimeout: 10_000, maxHeaderSize: 8_192 }, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const url = new URL('http://127.0.0.1' + (req.url?.startsWith('/') ? req.url : '/'));
    if (req.headers.host !== host) {
      res.writeHead(400).end('Invalid authorization response');
      return;
    }
    if (url.pathname === cancelPath && req.method === 'POST' && req.headers.origin === `http://${host}` && !redeemed && !closed) {
      closed = true;
      const zh = /^zh(?:-|,|;|$)/i.test(req.headers['accept-language'] ?? '');
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
        .end(zh ? '已取消，可以返回桌面应用。' : 'Cancelled. You can return to the desktop app.');
      callback.reject(createIpcError('CONNECTION_CANCELLED', 'Browser authorization cancelled'));
      return;
    }
    if (url.pathname === connectPath) {
      const language = req.headers['accept-language'];
      if (req.method === 'GET' && !closed) {
        renderForm(res, language, boundOrigin);
      } else if (req.method === 'POST' && req.headers.origin === `http://${host}` && !submitting && !origin && !closed) {
        submitting = true;
        void (async () => {
          let chosen: string | null = null;
          try {
            chosen = await readConnectAddress(req);
            if (!chosen || (addressMode === 'fixed' && boundOrigin && chosen !== boundOrigin) ||
                (addressMode === 'change' && chosen === boundOrigin)) {
              renderForm(res, language, boundOrigin, true);
              return;
            }
            const metadata = await request<{
              issuer: string; authorization_endpoint: string; token_endpoint: string;
            }>(chosen, '/.well-known/oauth-authorization-server');
            if (parseAlbertServerUrl(metadata?.issuer) !== chosen ||
                URL.parse(metadata.authorization_endpoint)?.href !== chosen + '/oauth/authorize' ||
                URL.parse(metadata.token_endpoint)?.href !== chosen + '/oauth/token') {
              renderForm(res, language, chosen ?? boundOrigin, true);
              return;
            }
            if (closed || res.destroyed) return;
            origin = chosen;
            res.writeHead(303, { Location: chosen + authorizationUrl }).end();
          } catch {
            if (!res.destroyed) renderForm(res, language, chosen ?? boundOrigin, true);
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
    if (req.method !== 'GET' || url.pathname !== callbackPath || !matchesState || !origin || redeemed || closed) {
      res.writeHead(400).end('Invalid authorization response');
      return;
    }
    redeemed = true;
    const verifiedOrigin = origin;
    const [code, duplicateCode] = url.searchParams.getAll('code');
    if (!code || duplicateCode !== undefined || code.length > 1024 || url.searchParams.has('error')) {
      const message = `${BRAND_NAME} authorization was not completed`;
      res.writeHead(400).end(message);
      callback.reject(url.searchParams.get('error') === 'access_denied'
        ? createIpcError('CONNECTION_CANCELLED', message) : new Error(message));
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
  const timeout = setTimeout(() => {
    callback.reject(createIpcError('CONNECTION_TIMEOUT', `${BRAND_NAME} browser authorization timed out`));
  }, 120_000);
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

interface AlbertCatalogPage {
  total_count: number;
  models: Array<{
    id: string; display_name: string; kind: string; protocol: string; ownership_type: string;
    model?: string; supports_reasoning?: boolean;
  }>;
}

export async function readAlbertEnterpriseProviders(origin: string, accountId: string, accessToken: string): Promise<Provider[]> {
  const headers = { Authorization: `Bearer ${accessToken}` };
  const models = new Map<string, ProviderRuntimeModelConfig>();
  const pageSize = 100;
  for (let page = 1; page <= 100; page++) {
    const catalog = await request<AlbertCatalogPage>(origin,
      `/api/v1/models?owner=team&page=${page}&page_size=${pageSize}`, { headers });
    if (!Array.isArray(catalog.models)) throw new Error(`Invalid ${BRAND_NAME} model catalog`);
    for (const entry of catalog.models) {
      if (entry?.ownership_type !== 'system' || entry.kind !== 'text' || !uuid.test(entry.id) ||
          (entry.protocol !== 'openai_chat_completions' && entry.protocol !== 'openai_responses')) continue;
      const protocol = entry.protocol === 'openai_responses' ? 'openai-responses' : 'openai-chat';
      const suffix = '@' + entry.id;
      const upstreamModel = typeof entry.model === 'string' && entry.model.endsWith(suffix)
        ? entry.model.slice(0, -suffix.length) : '';
      const efforts = entry.supports_reasoning === true && upstreamModel
        ? enterpriseModelEfforts(upstreamModel, protocol) : [];
      models.set(entry.id, {
        id: entry.id,
        name: typeof entry.display_name === 'string' && entry.display_name.trim() ? entry.display_name : entry.id,
        nameExplicit: true,
        route: { baseUrl: origin + '/v1', wireProtocol: protocol },
        reasoning: efforts.length > 0,
        ...(efforts.length > 0 ? { discoveredMetadata: { efforts: [...efforts] } } : {}),
      });
    }
    if (catalog.models.length < pageSize || page * pageSize >= catalog.total_count) {
      if (!models.size) return [];
      const identity = createHash('sha256').update(JSON.stringify([origin, accountId])).digest('hex').slice(0, 20);
      const provider = buildUserProvider({
        id: `aibert-enterprise-${identity}`,
        name: BRAND_NAME,
        runtimes: { codex: { baseUrl: origin + '/v1', models: [...models.values()] } },
      });
      return [{ ...provider, source: 'organization' }];
    }
  }
  throw new Error(`${BRAND_NAME} model catalog exceeds the supported size`);
}

export async function connectAlbertModel(enterprise = false, changeServer = false) {
  const owner = activeOwnerScopeKey();
  const profile = readAlbertProfileBinding();
  const assertCurrent = () => {
    const current = readAlbertProfileBinding();
    if (activeOwnerScopeKey() !== owner || isAppSessionBoundaryPending() ||
        (profile ? !matchesAlbertProfile(profile, current) : current !== null)) {
      throw new Error(`Account changed during ${BRAND_NAME} sign-in`);
    }
  };
  const { origin, tokens } = await authorizeInBrowser(
    profile?.origin ?? null, undefined, changeServer ? 'change' : enterprise ? 'editable' : 'fixed',
  );
  const headers = { Authorization: `Bearer ${tokens.access_token}` };
  const changingOrigin = profile !== null && profile.origin !== origin;
  let account: AlbertAccount;
  try {
    assertCurrent();
    account = await request<AlbertAccount>(origin, '/api/v1/me', { headers });
    if (!uuid.test(account?.id) || (enterprise &&
        (typeof account.name !== 'string' || typeof account.email !== 'string'))) {
      throw new Error(`Invalid ${BRAND_NAME} account profile`);
    }
    if (profile && profile.accountId !== account.id) {
      throw new Error(`This local profile is linked to another ${BRAND_NAME} account`);
    }
  } catch (error) {
    if (enterprise) await revokeAlbertGrant(origin, tokens.refresh_token).catch(() => undefined);
    throw error;
  }
  const binding: AlbertProfileBinding = profile
    ? changingOrigin ? { ...profile, origin, machineId: randomUUID(), alternateGrant: !profile.alternateGrant } : profile
    : { origin, accountId: account.id, machineId: randomUUID() };
  const registerClient = () => request<unknown>(origin, `/api/v1/endpoints/${binding.machineId}`, {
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
  });
  const rememberAuthorization = (modelKey?: AlbertModelKey) => {
    if (changingOrigin) {
      // Stage the fresh grant in the inactive encrypted slot. The atomic binding
      // write is the commit point. A failed write leaves the old slot selected.
      storeAlbertAuthorization(binding, tokens, modelKey);
      let saved: AlbertAccountProfile;
      try {
        saved = saveAlbertProfile(binding, account);
      } catch (error) {
        try { albertOAuthSecret.remove(binding.alternateGrant); } catch { /* Inactive slot. */ }
        throw error;
      }
      refreshPending = null;
      activateAlbertAuthorization(binding, tokens, modelKey);
      // Retire local access even when the old server is offline.
      try { albertOAuthSecret.remove(profile?.alternateGrant); } catch { /* Inactive slot. */ }
      return saved;
    }
    const saved = saveAlbertProfile(binding, account);
    rememberAlbertAuthorization(binding, tokens, modelKey);
    return saved;
  };

  if (!enterprise) {
    const catalog = await request<{
      models: Array<{ id: string; display_name: string; kind: string; protocol: string }>;
    }>(origin, '/api/v1/models?page=1&page_size=100', { headers });
    const model = catalog.models.find((entry) => uuid.test(entry.id) && entry.kind === 'text' &&
      (entry.protocol === 'openai_chat_completions' || entry.protocol === 'openai_responses'));
    const modelConnection = model ? await provisionAlbertModel(origin, headers, model) : null;
    return {
      enterprise: false as const, model: modelConnection, registerClient,
      rememberAuthorization: () => rememberAuthorization(),
    };
  }
  try {
    assertCurrent();
    const providers = await readAlbertEnterpriseProviders(origin, account.id, tokens.access_token);
    assertCurrent();
    const previous = changingOrigin ? null : readAlbertStoredAuthorization(binding);
    if (validAlbertModelKey(previous?.modelKey)) await revokeAlbertModelKey(origin, tokens.access_token, previous.modelKey.id);
    if (typeof previous?.refreshToken === 'string' && previous.refreshToken && previous.refreshToken !== tokens.refresh_token) {
      await revokeAlbertGrant(origin, previous.refreshToken);
    }
    assertCurrent();
    const modelKey = providers.length ? await provisionAlbertModelKey(origin, tokens.access_token) : undefined;
    return {
      origin,
      changingOrigin,
      accountId: binding.accountId,
      providers,
      apiKey: modelKey?.api_key ?? null,
      discard: async () => {
        if (modelKey) await revokeAlbertModelKey(origin, tokens.access_token, modelKey.id).catch(() => undefined);
        await revokeAlbertGrant(origin, tokens.refresh_token);
      },
      enterprise: true as const,
      rememberAuthorization: () => rememberAuthorization(modelKey),
      registerClient,
    };
  } catch (error) {
    await revokeAlbertGrant(origin, tokens.refresh_token).catch(() => undefined);
    throw error;
  }
}

export async function restoreAlbertModelWorkspace() {
  const owner = activeOwnerScopeKey();
  const binding = activeAlbertProfile();
  if (!binding) return null;
  const access = await getAlbertAuthorization();
  if (!access) return null;
  const current = () => owner === activeOwnerScopeKey() && matchesAlbertProfile(binding, activeAlbertProfile()) &&
    authorization?.tokens.access_token === access.accessToken;
  const account = await request<AlbertAccount>(access.origin, '/api/v1/me', {
    headers: { Authorization: `Bearer ${access.accessToken}` },
  });
  if (account?.id !== binding.accountId || !current()) return null;
  const providers = await readAlbertEnterpriseProviders(access.origin, binding.accountId, access.accessToken);
  if (!current() || !authorization) return null;
  let modelKey = authorization.modelKey;
  if (!modelKey && providers.length) {
    modelKey = await provisionAlbertModelKey(access.origin, access.accessToken);
    try {
      if (!current() || !authorization) return null;
      storeAlbertAuthorization(binding, authorization.tokens, modelKey);
      authorization.modelKey = modelKey;
    } finally {
      if (authorization?.modelKey !== modelKey) {
        await revokeAlbertModelKey(access.origin, access.accessToken, modelKey.id).catch(() => undefined);
      }
    }
  }
  return { owner, origin: binding.origin, accountId: binding.accountId, providers, apiKey: modelKey?.api_key ?? null };
}

async function provisionAlbertModelKey(origin: string, accessToken: string): Promise<AlbertModelKey> {
  const key = await request<AlbertModelKey>(origin, '/api/v1/api-keys', {
    method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: `${BRAND_NAME} Desktop`, scopes: ['model:invoke'] }),
  });
  if (!validAlbertModelKey(key)) throw new Error(`Missing ${BRAND_NAME} model key`);
  return { id: key.id, api_key: key.api_key };
}

async function revokeAlbertModelKey(origin: string, accessToken: string, keyId: string): Promise<void> {
  const response = await fetch(origin + '/api/v1/api-keys/' + keyId, {
    method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` },
    redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  await response.body?.cancel();
  if (!response.ok && response.status !== 404) {
    throwIpcError('CONNECTION_FAILED', 'Could not revoke the enterprise model connection');
  }
}

async function provisionAlbertModel(
  origin: string,
  headers: Record<string, string>,
  model: { id: string; display_name: string; protocol: string },
) {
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
    revoke: () => request<void>(origin, '/api/v1/api-keys/' + key.id, { method: 'DELETE', headers }),
  };
}
