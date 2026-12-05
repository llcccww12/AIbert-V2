/**
 * 测试价值
 * - 生产入口与可观察结果：供应商分享登记、已登记访客的准入和附件路由、撤销后的成员及分享清理。
 * - Bug／规则依据：docs/dev-rules/protocol-compatibility/agent-net-linked-provider-shares.md。
 * - 现有覆盖缺口：普通分享用例不处理已有登记及重试中的撤销。
 * - 最小失败输入：一个已登记成员被撤销，或分享已删除但中转暂未确认。
 * - tier：unit；内存文件系统、系统钥匙串、账号与网络边界替换为桩，无真实网络、无用户数据。
 * - 实测耗时：2026-11-27 本机单独运行约 2.5 秒（测试体 0.47 秒，其余为模块加载）。
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDelegation, createPrivateNetwork, generateIdentity, issueCertificate, type Identity } from '@aibert/agent-net-relay';
import { AgentNetClient } from '@aibert/agent-net-relay/client';
import type { DelegationRequest } from '@aibert/agent-net-protocol';
import { providerShareGuestPeer, providerShareHostPeer } from '@aibert/device-link';

const OFFICIAL = 'https://agent-net.example.test';
const state = vi.hoisted(() => ({ key: 'owner-a', selfDeviceId: 'self-device', files: new Map<string, string>(), http: vi.fn(), card: vi.fn(),
  api: null as any, active: true, agentNetEnabled: true, linkedSupported: true, scopedTarget: vi.fn() }));
vi.mock('node:fs', () => ({ default: {
  existsSync: (file: string) => state.files.has(file), statSync: (file: string) => ({ size: state.files.get(file)?.length ?? 0 }),
  readFileSync: (file: string) => state.files.get(file), mkdirSync() {},
  writeFileSync(file: string, data: string) { state.files.set(file, data); },
  renameSync(from: string, to: string) { state.files.set(to, state.files.get(from)!); state.files.delete(from); },
  rmSync: (file: string) => state.files.delete(file),
} }));
vi.mock('electron', () => ({ safeStorage: {
  encryptString: (value: string) => Buffer.from('unit-vault:' + value),
  decryptString: (value: Buffer) => value.toString().slice('unit-vault:'.length),
} }));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ info() {}, warn() {}, debug() {}, error() {} }) }));
vi.mock('../../appSessionState.js', () => ({ activeOwnerScopeKey: () => state.key, isAppSessionBoundaryPending: () => false }));
vi.mock('../../authManager.js', () => ({ getCurrentUserId: () => 'account-' + state.key, getDeviceId: () => state.selfDeviceId,
  getActiveAuthRealm: () => 'global', getAuthState: () => ({ isAuthenticated: true }) }));
vi.mock('../../clientEndpointsService.js', () => ({ getClientEndpoint: (key: string) => key === 'agentNetApiBaseUrl' ? OFFICIAL : 'https://auth.example.test' }));
vi.mock('../../serverApiClient.desktop.js', () => ({ serverApiFetch: state.card }));
vi.mock('../../maker-host/outbound-fetch.desktop.js', () => ({ outboundFetch: state.http }));
vi.mock('../selfHostedRelayConfig.js', () => ({ secureStorageAvailable: () => true, readRelayConfig: () => null,
  relayDataPath: (_area: string, file: string) => '/unit-only-vault/' + state.key + '/' + file }));
vi.mock('../selfHostedRelayRouting.js', () => ({ activeSelfHostedRelay: () => null }));
vi.mock('../settings-store.desktop.js', () => ({ readDeviceLinkSettings: () => ({ agentNetEnabled: state.agentNetEnabled }) }));
vi.mock('../linkWebSocket.desktop.js', () => ({ openLinkWebSocket: () => { throw new Error('NO_REAL_SOCKETS'); } }));
vi.mock('../agentNetOfficial.js', () => ({ officialAgentNetBase: () => OFFICIAL, currentOfficialAgentNetClient: () => state.api,
  outgoingOfficialAgentNetClient: () => state.api }));
vi.mock('../agentNetRuntime.js', () => ({ currentAgentNetClient: () => state.active ? state.api : null, isAgentNetActive: () => state.active,
  supportsLinkedProviderShares: () => state.linkedSupported, currentAgentNetScopedTarget: state.scopedTarget }));
import { __testing, handleProviderShareAgentNetLink,
  linkedProviderShareAdmission, linkedProviderShareMediaTarget, reconcileLinkedProviderShares,
  revokeLinkedProviderShareGuests, setLinkedShareControlTransport } from '../agentNetLinkedShares.js';

/** Account-service identity card shape: a JWT whose iat/exp the sharing client reads for its lifetime. */
function unitIdentityCard() {
  const iat = Math.floor(Date.now() / 1000), exp = iat + 300;
  return { card: ['e30', Buffer.from(JSON.stringify({ iat, exp })).toString('base64url'), 'unit-signature'].join('.'),
    expiresAt: new Date(exp * 1000).toISOString() };
}
function accountNetwork(deviceId: string, subject: string) {
  const identity = generateIdentity(deviceId), { root, bootstrap } = createPrivateNetwork('Unit ' + subject, identity);
  const certificate = issueCertificate(root, { networkId: 'account:' + subject, subject, identity, role: 'owner' });
  return { root, identity, certificate, rootPublicKey: bootstrap.rootPublicKey };
}
const request = (guest: Identity, overrides: Partial<DelegationRequest> = {}): DelegationRequest => ({ id: '00000000-0000-4000-8000-000000000001',
  kind: 'provider-share', networkId: 'account:account-owner-a', hostDeviceId: 'self-device', resourceId: 'share-1', guestDeviceId: guest.deviceId,
  guestSigningKey: guest.signingKey, guestTransportKey: guest.transportKey, scope: { memberId: 'member-1', guestSubject: 'guest-account', memberVersion: 1 },
  requestedAt: Date.now(), expiresAt: Date.now() + 60_000, ...overrides });
const calls = (method: string, suffix: string) => state.http.mock.calls.filter(([url, init]) =>
  String(url).endsWith(suffix) && ((init as RequestInit | undefined)?.method ?? 'GET') === method);

beforeEach(() => {
  state.key = 'owner-a'; state.selfDeviceId = 'self-device'; state.files.clear(); state.active = true;
  state.agentNetEnabled = true; state.linkedSupported = true;
  state.http.mockReset(); state.card.mockReset(); state.scopedTarget.mockReset();
  state.card.mockImplementation(async () => unitIdentityCard());
  const own = accountNetwork('self-device', 'account-owner-a');
  state.api = new AgentNetClient(OFFICIAL, own.identity, own.certificate, own.rootPublicKey, undefined, { fetch: state.http });
});
afterEach(() => { __testing.reset(); vi.useRealTimers(); });

it('registers a guest key only on a capable official service and admits exactly that key until the member is revoked', async () => {
  const guest = generateIdentity('guest-laptop'), peer = providerShareGuestPeer('share-1', 'member-1', guest.deviceId);
  const keys = { version: 1, signingKey: guest.signingKey, transportKey: guest.transportKey } as const;
  // Agent-Net off, or a service without `linked-provider-shares-v1`: answered locally, nothing sent anywhere.
  state.active = false;
  await expect(handleProviderShareAgentNetLink(peer, keys)).resolves.toEqual({ unavailable: 'agent-net-off' });
  state.active = true; state.linkedSupported = false;
  await expect(handleProviderShareAgentNetLink(peer, keys)).resolves.toEqual({ unavailable: 'relay-unsupported' });
  expect(state.http).not.toHaveBeenCalled();
  state.linkedSupported = true;
  await expect(handleProviderShareAgentNetLink(providerShareHostPeer('share-1', 'self-device'), keys)).rejects.toThrow('INVALID_PARAMS');

  state.http.mockImplementation(async (url: string) => String(url).endsWith('/provider-shares/linked')
    ? Response.json({ shareId: 'share-1', linked: true }) : Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 }));
  await expect(handleProviderShareAgentNetLink(peer, keys)).resolves.toEqual({ route: { server: OFFICIAL,
    networkId: 'account:account-owner-a', rootPublicKey: state.api.rootPublicKey, hostDeviceId: 'self-device', region: 'global' } });
  const [linked] = calls('POST', '/api/agent-net/sharing/provider-shares/linked');
  expect(JSON.parse(String((linked[1] as RequestInit).body))).toEqual({ shareId: 'share-1' });
  // The service only accepts a certified device of the network for this write.
  expect(new Headers((linked[1] as RequestInit).headers).get('x-agent-net-authorization')).toMatch(/^AgentNet /);

  expect(linkedProviderShareAdmission(request(guest))).toBe(true);
  const other = generateIdentity('guest-laptop');
  expect(linkedProviderShareAdmission(request(guest, { guestSigningKey: other.signingKey, guestTransportKey: other.transportKey }))).toBe(false);
  expect(linkedProviderShareAdmission(request(guest, { scope: { memberId: 'member-2', guestSubject: 'guest-account', memberVersion: 1 } }))).toBe(false);
  expect(linkedProviderShareAdmission(request(guest, { guestDeviceId: 'guest-phone' }))).toBe(false);
  // Not a linked share: the ordinary Agent-Net sharing rule decides.
  expect(linkedProviderShareAdmission(request(guest, { resourceId: 'native-share' }))).toBeNull();
  // The registration is durable: a restart keeps admitting the same key without asking the guest again.
  __testing.reset();
  expect(linkedProviderShareAdmission(request(guest))).toBe(true);
  // Attachments to this guest use Agent-Net only while its control link to this computer came over the session.
  const signed = createDelegation(state.api.identity, state.api.certificate, { kind: 'provider-share', resourceId: 'share-1',
    scope: { memberId: 'member-1', guestSubject: 'guest-account', memberVersion: 1 }, guest });
  state.scopedTarget.mockReturnValue({ relayId: 'guest:' + signed.id, transportKey: guest.transportKey, delegation: signed });
  expect(linkedProviderShareMediaTarget(peer)).toBeNull();
  setLinkedShareControlTransport(controller => controller === peer);
  expect(linkedProviderShareMediaTarget(peer)).toMatchObject({ recipient: 'guest:' + signed.id, grantId: signed.id });

  // Pausing or removing the member forgets its key and withdraws only its signed leases.
  const grant = (id: string, resourceId: string) => ({ id, kind: 'provider-share', resourceId, guestDeviceId: guest.deviceId, scope: { memberId: 'member-1' } });
  state.http.mockImplementation(async (url: string, init?: RequestInit) => String(url).endsWith('/api/agent-net/grants') && init?.method === 'GET'
    ? Response.json({ grants: [grant('11111111-1111-4111-8111-111111111111', 'share-1'), grant('22222222-2222-4222-8222-222222222222', 'share-2')] })
    : Response.json({ deleted: true }));
  revokeLinkedProviderShareGuests(controller => controller === peer);
  expect(linkedProviderShareAdmission(request(guest))).toBe(false);
  await vi.waitFor(() => expect(calls('DELETE', '/api/agent-net/grants/11111111-1111-4111-8111-111111111111')).toHaveLength(1));
  expect(calls('DELETE', '/api/agent-net/grants/22222222-2222-4222-8222-222222222222')).toHaveLength(0);

  // A share deleted from the owner's V1 list is no longer registered on Agent-Net.
  reconcileLinkedProviderShares(new Map([['share-1', new Set(['member-1'])]]));
  expect(calls('POST', '/provider-shares/linked/share-1/remove')).toHaveLength(0);
  reconcileLinkedProviderShares(new Map());
  // Until the service confirms the removal the record stays, admitting nobody and serving no attachments.
  expect(linkedProviderShareAdmission(request(guest))).toBe(false);
  expect(linkedProviderShareMediaTarget(peer)).toBeNull();
  await vi.waitFor(() => expect(calls('POST', '/api/agent-net/sharing/provider-shares/linked/share-1/remove')).toHaveLength(1));
  await vi.waitFor(() => expect(linkedProviderShareAdmission(request(guest))).toBeNull());
});

// Review #13268: the local record used to be deleted before the service removal, so an offline host or a failed request
// left the registration behind for good (each network holds at most 256). Unit; only Date is faked.
it('keeps a deleted share queued for removal until the service confirms, retrying at most every 10 minutes', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const guest = generateIdentity('guest-laptop'), peer = providerShareGuestPeer('share-1', 'member-1', guest.deviceId);
  let removal: 'fail' | 'ok' = 'fail';
  state.http.mockImplementation(async (url: string) => String(url).endsWith('/provider-shares/linked') ? Response.json({ shareId: 'share-1', linked: true })
    : String(url).endsWith('/linked/share-1/remove') ? removal === 'ok' ? Response.json({ removed: true })
      : Response.json({ error: { code: 'SERVICE_UNAVAILABLE' } }, { status: 503 }) : Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 }));
  await handleProviderShareAgentNetLink(peer, { version: 1, signingKey: guest.signingKey, transportKey: guest.transportKey });
  const removals = () => calls('POST', '/api/agent-net/sharing/provider-shares/linked/share-1/remove').length;
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
  // Not on Agent-Net at the moment: queued, nothing sent.
  state.active = false;
  reconcileLinkedProviderShares(new Map());
  expect(removals()).toBe(0);
  state.active = true;
  reconcileLinkedProviderShares(new Map());
  await vi.waitFor(() => expect(removals()).toBe(1));
  await settle();
  // The service failed: still queued (and admitting nobody); the next snapshot inside the window does not ask again.
  expect(linkedProviderShareAdmission(request(guest))).toBe(false);
  reconcileLinkedProviderShares(new Map());
  expect(removals()).toBe(1);
  removal = 'ok'; vi.setSystemTime(Date.now() + 10 * 60_000 + 1);
  reconcileLinkedProviderShares(new Map());
  await vi.waitFor(() => expect(removals()).toBe(2));
  await vi.waitFor(() => expect(linkedProviderShareAdmission(request(guest))).toBeNull());
  reconcileLinkedProviderShares(new Map());
  expect(removals()).toBe(2);
});

it('reports an old service when linking returns 404 instead of failing the guest', async () => {
  const guest = generateIdentity('guest-laptop'), peer = providerShareGuestPeer('share-1', 'member-1', guest.deviceId);
  state.http.mockResolvedValue(Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 }));
  await expect(handleProviderShareAgentNetLink(peer, { version: 1, signingKey: guest.signingKey, transportKey: guest.transportKey }))
    .resolves.toEqual({ unavailable: 'relay-unsupported' });
  expect(linkedProviderShareAdmission(request(guest))).toBeNull();
});
