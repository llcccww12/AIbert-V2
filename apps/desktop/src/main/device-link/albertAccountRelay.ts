import { createHash } from 'node:crypto';
import os from 'node:os';
import { ipcMain } from 'electron';
import {
  ACCOUNT_MEMBER_PATH, accountRelayOrigin, startAccountRelay, type RelayHandle,
} from '@aibert/agent-net-relay';
import { AgentNetClient } from '@aibert/agent-net-relay/client';
import { BRAND_NAME } from '@aibert/maker-shared/branding';
import { ALBERT_ACCOUNT_RELAY_CHANNEL, type AlbertRelayRoute, type AlbertRelayState } from '../../shared/albertAccountRelay.js';
import { getAlbertAccountScope } from '../albertLogin.js';
import { onAppSessionInvalidated } from '../appSessionState.js';
import { onQuit } from '../lifecycle.js';
import { outboundFetch } from '../maker-host/outbound-fetch.desktop.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { atomicWriteFileSync, readAtomicFileSync } from '../utils/atomicWriteFile.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import { ensureOfficialAgentNetClient } from './agentNetOfficial.js';
import { deviceName } from './deviceName.js';
import { getDeviceLinkInvokeContext } from './invoke-context.js';
import { restartDeviceLinkForRelayChange } from './index.js';
import { openLinkWebSocket } from './linkWebSocket.desktop.js';
import { relayDataPath } from './selfHostedRelayConfig.js';
import { privateSharingIdentity } from './sharingIdentity.js';
import { installAlbertAccountRelayRouting } from './albertAccountRelayRouting.js';

const localPort = 47821;
const localUrl = `http://127.0.0.1:${localPort}`;
const localName = () => deviceName().trim() || BRAND_NAME;
type Selection = Pick<AlbertRelayState, 'selected' | 'routes'>;
let cached: { path: string; data: Selection } | null = null;
let host: { scope: string; relay: RelayHandle } | null = null;
let commandPending = false;
let startingHost: { scope: string; work: Promise<void> } | null = null;

function storagePath() {
  const identity = privateSharingIdentity();
  if (!identity) return null;
  const key = createHash('sha256').update(JSON.stringify([identity.origin, identity.accountId, identity.machineId])).digest('hex');
  return relayDataPath('account-relay', key, 'selection.json');
}

function selection(): Selection {
  const path = storagePath();
  const empty: Selection = { selected: null, routes: [] };
  if (!path) return empty;
  if (cached?.path === path) return cached.data;
  let saved: Partial<Selection> | null = null;
  try {
    const raw = readAtomicFileSync(path);
    saved = raw ? JSON.parse(raw) as Partial<Selection> | null : null;
  } catch { return empty; }
  const routes = Array.isArray(saved?.routes) ? saved.routes.filter(route => route
    && ['host', 'server', 'joined'].includes(route.kind) && route.url === accountRelayOrigin(route.url, true)
    && (route.kind !== 'host' || route.url === localUrl) && typeof route.name === 'string') : [];
  const data = { routes, selected: routes.some(route => route.url === saved?.selected) ? saved!.selected! : null };
  cached = { path, data };
  return data;
}

export function selectedAlbertAccountRelay(): AlbertRelayRoute | null {
  const saved = selection();
  return saved.routes.find(route => route.url === saved.selected) ?? null;
}

async function stopHost() {
  const previous = host;
  host = null;
  await previous?.relay.close();
}

function currentScope() {
  const scope = getAlbertAccountScope();
  const assertCurrent = () => {
    if (!scope || scope !== getAlbertAccountScope() || !privateSharingIdentity()) throw new Error('NOT_SIGNED_IN');
  };
  assertCurrent();
  return { scope: scope!, assertCurrent };
}

async function startHost(official: AgentNetClient, assertCurrent: () => void) {
  const scope = getAlbertAccountScope()!;
  if (host?.scope === scope) return;
  if (startingHost?.scope === scope) return startingHost.work;
  const previous = startingHost?.work;
  const work = (async () => {
    await previous?.catch(() => undefined);
    assertCurrent();
    await stopHost();
    assertCurrent();
    const relay = await startAccountRelay({
      dataDir: relayDataPath('account-relay', official.certificate.subject, 'host'),
      authority: official.base, rootPublicKey: official.rootPublicKey, accountId: official.certificate.subject,
      name: localName(), host: '0.0.0.0', port: localPort, fetch: outboundFetch,
    });
    try { assertCurrent(); } catch (error) { await relay.close(); throw error; }
    host = { scope, relay };
  })();
  startingHost = { scope, work };
  try { await work; } finally { if (startingHost?.work === work) startingHost = null; }
}

export async function connectAlbertAccountRelay(official: AgentNetClient, route: AlbertRelayRoute, assertCurrent: () => void) {
  if (route.kind === 'host') await startHost(official, assertCurrent);
  const api = new AgentNetClient(route.url, official.identity, official.certificate, official.rootPublicKey, undefined, {
    ownerPinnedHttp: true, fetch: outboundFetch,
    createWebSocket: (url, options) => openLinkWebSocket('agent-net', url, options),
  });
  assertCurrent();
  // The receiving relay gets one proof, valid only for the account server's self-membership route.
  const result = await api.request<{ rootPublicKey: string; certificate: { signature: string } }>('POST', '/enroll', {
    accountProof: official.header('GET', ACCOUNT_MEMBER_PATH),
    deviceName: localName().slice(0, 64),
  });
  assertCurrent();
  if (result.rootPublicKey !== official.rootPublicKey || result.certificate?.signature !== official.certificate.signature) {
    throw new Error('ACCOUNT_RELAY_MEMBERSHIP_DENIED');
  }
  return api;
}

function getState(error?: string): AlbertRelayState {
  const identity = privateSharingIdentity();
  const localAddress = host
    ? Object.values(os.networkInterfaces()).flatMap(entries => entries ?? []).filter(entry => !entry.internal && entry.family === 'IPv4')
      .map(entry => accountRelayOrigin(`http://${entry.address}:${localPort}`, true)).find(Boolean) ?? null
    : null;
  return { authority: identity?.origin ?? '', ...selection(), localAddress, ...(error ? { error } : {}) };
}

async function probe(routeUrl: string, authority: string) {
  const result = await outboundFetch(routeUrl + '/api/agent-net/info', {
    signal: AbortSignal.timeout(5_000), redirect: 'error',
  });
  if (!result.ok) throw new Error('RELAY_UNAVAILABLE');
  const info = await result.json() as { accountRelay?: { authority?: unknown; name?: unknown } };
  if (info.accountRelay?.authority !== authority) throw new Error('ACCOUNT_RELAY_MEMBERSHIP_DENIED');
  const name = info.accountRelay.name;
  return typeof name === 'string' ? name.slice(0, 64) : routeUrl;
}

const errors = new Set(['NOT_SIGNED_IN', 'RELAY_UNAVAILABLE', 'ACCOUNT_RELAY_MEMBERSHIP_DENIED',
  'ACCOUNT_RELAY_AUTHORITY_UNAVAILABLE', 'ACCOUNT_RELAY_PROOF_REQUIRED', 'INVALID_LINK', 'PORT_IN_USE', 'BUSY',
  'BUNDLE_MISSING', 'DEPLOY_FAILED', 'DOWNLOAD_FAILED', 'RELAY_MISMATCH', 'SSH_FAILED', 'SHELL_UNAVAILABLE',
  'UNSUPPORTED_SYSTEM', 'NEEDS_ROOT']);

export function registerAlbertAccountRelayIpc() {
  installAlbertAccountRelayRouting(selectedAlbertAccountRelay, connectAlbertAccountRelay);
  onAppSessionInvalidated(() => { cached = null; void stopHost(); });
  onQuit('albert-account-relay', stopHost);
  ipcMain.handle(ALBERT_ACCOUNT_RELAY_CHANNEL, async (event, raw: unknown) => {
    assertTrustedAppRendererEvent(event);
    if (getDeviceLinkInvokeContext() || !privateSharingIdentity()) throwIpcError('PERMISSION_DENIED', 'AIbert account required');
    if (!raw || typeof raw !== 'object') throwIpcError('INVALID_PARAMS', 'Invalid relay command');
    const command = raw as { type?: unknown; url?: unknown; sshHostId?: unknown };
    if (command.type === 'state') return getState();
    if (commandPending) return getState('BUSY');
    if (typeof command.type !== 'string' || !['host', 'use', 'join', 'deploy'].includes(command.type)) throwIpcError('INVALID_PARAMS', 'Invalid relay command');
    commandPending = true;
    try {
      const { assertCurrent } = currentScope();
      const saved = selection();
      let route: AlbertRelayRoute | null = null;
      if (!(command.type === 'use' && command.url === null)) {
        const official = await ensureOfficialAgentNetClient(localName());
        assertCurrent();
        if (command.type === 'host') {
          route = { kind: 'host', url: localUrl, name: localName() };
        } else {
          const origin = accountRelayOrigin(command.url, command.type !== 'deploy');
          if (!origin || origin === official.base || origin === localUrl) throw new Error('INVALID_LINK');
          if (command.type === 'use') {
            route = saved.routes.find(item => item.url === origin) ?? null;
            if (!route) throw new Error('INVALID_LINK');
          } else {
            if (command.type === 'deploy') {
              if (!origin.startsWith('https:') || !official.base.startsWith('https:')
                || typeof command.sshHostId !== 'string' || command.sshHostId.length > 128) throw new Error('INVALID_LINK');
              const { deployAccountRelayToServer } = await import('./selfHostedRelayDeploy.js');
              assertCurrent();
              await deployAccountRelayToServer(command.sshHostId, {
                authority: official.base, accountId: official.certificate.subject, rootPublicKey: official.rootPublicKey,
                name: new URL(origin).hostname,
              }, assertCurrent);
            }
            assertCurrent();
            route = { url: origin, kind: command.type === 'deploy' ? 'server' : 'joined', name: await probe(origin, official.base) };
          }
        }
        await connectAlbertAccountRelay(official, route, assertCurrent);
      }
      assertCurrent();
      const next = {
        selected: command.type === 'deploy' ? saved.selected : route?.url ?? null,
        routes: route ? [route, ...saved.routes.filter(item => item.url !== route!.url)].slice(0, 32) : saved.routes,
      };
      const path = storagePath()!;
      atomicWriteFileSync(path, JSON.stringify(next));
      cached = { path, data: next };
      if (next.selected !== saved.selected) {
        if (route?.kind !== 'host') await stopHost();
        assertCurrent();
        restartDeviceLinkForRelayChange();
      }
      return getState();
    } catch (error) {
      if (host && selectedAlbertAccountRelay()?.kind !== 'host') await stopHost();
      const code = (error as { code?: string })?.code ?? (error instanceof Error ? error.message : '');
      return getState(code === 'EADDRINUSE' ? 'PORT_IN_USE' : errors.has(code) ? code : 'RELAY_UNAVAILABLE');
    } finally { commandPending = false; }
  });
}
