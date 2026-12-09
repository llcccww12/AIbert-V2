/**
 * 生产入口：ensureOwnerAgentNetBootstrap/currentAgentNetClient；检验密钥只交现有 vault、Root 绑定和冷重启一致性。
 * 规则：凭据与本地存储规则、V2 独立身份/无损 V1。原 relay config 测试没有 V2 私钥与多实例首次初始化。
 * 最小失败输入：两个实例从同一旧 seed 初始化；错账号旧证书；损坏 V2 私钥。tier：unit，现有宿主边界注入。
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { AgentNetWorkerSocket } from '@aibert/agent-net';
import { DeviceLinkRegistrationRemovedError } from '@aibert/device-link';
import { generateIdentity, issueCertificate, publicBytes } from '@aibert/agent-net-relay';
import { AgentNetClient } from '@aibert/agent-net-relay/client';
import { outboundFetch } from '../../maker-host/outbound-fetch.desktop.js';
const state = vi.hoisted(() => ({ owner: 'membership-a', pending: false, enabled: true, onlyEncrypted: false, secrets: null as any, writes: [] as any[],
  enterprise: false, official: false, officialBase: 'https://agent-net.example.test', officialApi: null as any, officialEnsure: vi.fn(), relayCredential: 'unit' }));
vi.mock('@aibert/maker-shared/branding', async importOriginal => ({
  ...await importOriginal<typeof import('@aibert/maker-shared/branding')>(),
  get ALBERT_DESKTOP_BRAND() { return state.enterprise; },
}));
vi.mock('electron', () => ({ app: { getAppPath: () => '/unit-only-app' } }));
vi.mock('../../authManager.js', () => ({ getCurrentUserId: () => state.owner, getDeviceId: () => 'device-a' }));
vi.mock('../../albertLogin.js', () => ({
  getAlbertSharingIdentity: () => ({ origin: state.officialBase, accountId: state.owner, machineId: 'device-a' }),
}));
vi.mock('../../appSessionState.js', () => ({ activeOwnerScopeKey: () => state.owner, isAppSessionBoundaryPending: () => state.pending }));
vi.mock('../settings-store.desktop.js', () => ({ readDeviceLinkSettings: () => ({ agentNetEnabled: state.enabled, agentNetOnlyEncrypted: state.onlyEncrypted }) }));
vi.mock('../selfHostedRelayRouting.js', () => ({ activeSelfHostedRelay: () => state.official ? null : ({
  relayId: '11111111-1111-4111-8111-111111111111', name: 'unit relay', baseUrl: 'http://127.0.0.1:1', role: 'owner',
  credential: state.relayCredential, deviceId: 'device-a', ownerPublicKey: state.secrets?.agentNet?.rootPublicKey,
}), isAgentNetOnlyRelay: (relay: { credential?: string } | null) => relay !== null && relay.credential === '' }));
vi.mock('../selfHostedRelayConfig.js', () => ({
  readRelaySecrets: () => state.secrets,
  writeRelaySecrets: (_id: string, value: unknown) => { state.writes.push(value); state.secrets = value; },
  relayDataPath: () => '/unit-only-never-written',
}));
vi.mock('../../maker-host/outbound-fetch.desktop.js', () => ({ createOutboundHttpAgent: vi.fn(), outboundFetch: vi.fn() }));
vi.mock('../agentNetOfficial.js', () => ({ officialAgentNetBase: () => state.officialBase,
  currentOfficialAgentNetClient: () => state.officialApi, ensureOfficialAgentNetClient: state.officialEnsure, officialAgentNetSlot: () => 'unit-slot',
  officialAgentNetStatementIdentity: () => null }));
vi.mock('../deviceName.js', () => ({ deviceName: () => 'Unit device' }));
import { ensureOwnerAgentNetBootstrap, currentAgentNetClient, agentNetAllowsLegacy, createAgentNetOrLegacySocket,
  createAgentNetAppSocket, agentNetPeerSnapshot,
  officialAgentNetRemoved,
  useDeviceLinkDeviceList } from '../agentNetRuntime.js';
import { AGENT_NET_UDP_PORT_ENV, resetPeerOfficialStunCacheForTest } from '../agentNetStunDiscovery.js';
import { projectAgentNetDevice } from '../agentNetDeviceDirectory.js';

// App routing, unit: real directory projection; previous route/cache cases had
// no foreign App metadata. One offline Friend must retain both app and platform.
it('projects offline App labels without changing the device name or control flags', () => {
  const peer = projectAgentNetDevice({ certificate: { deviceId: 'friend' } as any, name: 'Mac', platform: 'darwin',
    app: 'cindy-friend', online: false, remoteControlEnabled: false, capabilities: [] }, 'self');
  expect(peer).toMatchObject({ deviceId: 'friend', name: 'Mac', platform: 'darwin', app: 'cindy-friend', online: false, remoteControlEnabled: false });
});
// 2026-11-26 用户定「被删后要能重新加入」：本机打开开关前问一次官方服务这台是否被移除过（officialAgentNetRemoved）：账号设备列表里
// 没有它（重新登录后 Device Link 照常，同账号电脑在 Agent-Net 上都拦它），或身份被撤销。缺口：新判断，selfHostedRelayRuntime.test.ts
// 只用它的替身。最小输入：列表里没有自己、读不到列表、没入过网、/directory 回 DEVICE_REVOKED、断网。tier:unit。
it('asks the official services whether this computer was removed: missing from the account list, or a revoked identity', async () => {
  const previous = state.secrets;
  const row = (deviceId: string) => ({ deviceId, name: deviceId, platform: null, appVersion: null, lastSeenAt: null,
    online: true, busy: false, remoteControlEnabled: true, isSelf: deviceId === 'device-a' });
  let listed: ReturnType<typeof row>[] | null = null;
  useDeviceLinkDeviceList(async () => listed);
  try {
    state.official = true;
    const directory = vi.fn();
    state.officialEnsure.mockResolvedValue({ directory });
    state.secrets = null;
    // Signed in again after a removal: not on the account's list. Removed, whether or not it ever enrolled on Agent-Net.
    listed = [row('desktop')];
    await expect(officialAgentNetRemoved()).resolves.toBe(true);
    listed = [row('desktop'), row('device-a')];
    await expect(officialAgentNetRemoved()).resolves.toBe(false); // Never enrolled: nothing more to ask, so no request.
    expect(state.officialEnsure).not.toHaveBeenCalled();
    state.secrets = { credential: 'agent-net-only', seed: 'A'.repeat(43), agentNet: {} };
    for (const [list, answer, removed] of [
      [[row('device-a')], Object.assign(new Error('DEVICE_REVOKED'), { status: 401, code: 'DEVICE_REVOKED' }), true],
      [null, Object.assign(new Error('DEVICE_REVOKED'), { status: 401, code: 'DEVICE_REVOKED' }), true],
      [null, Object.assign(new Error('AGENT_NET_NETWORK_ERROR'), { status: 0, code: 'AGENT_NET_NETWORK_ERROR' }), false],
      [[row('device-a')], null, false],
    ] as const) {
      listed = list ? [...list] : null;
      directory.mockReset();
      if (answer) directory.mockRejectedValueOnce(answer); else directory.mockResolvedValueOnce([]);
      await expect(officialAgentNetRemoved()).resolves.toBe(removed);
    }
    // A self-hosted relay keeps its own re-pairing: not asked.
    state.official = false; state.officialEnsure.mockClear(); listed = [row('desktop')];
    await expect(officialAgentNetRemoved()).resolves.toBe(false);
    expect(state.officialEnsure).not.toHaveBeenCalled();
  } finally { state.secrets = previous; useDeviceLinkDeviceList(async () => null); }
});
const relayId = '11111111-1111-4111-8111-111111111111';
beforeEach(() => { state.owner = 'membership-a'; state.pending = false; state.enabled = true; state.onlyEncrypted = false; state.writes = [];
  state.enterprise = false; state.official = false; state.officialBase = 'https://agent-net.example.test'; state.officialApi = null; state.officialEnsure.mockReset(); state.relayCredential = 'unit';
  resetPeerOfficialStunCacheForTest(); delete process.env[AGENT_NET_UDP_PORT_ENV]; });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); resetPeerOfficialStunCacheForTest(); delete process.env[AGENT_NET_UDP_PORT_ENV]; });
// Unit regression via the transport factory: enterprise enrollment refusal
// must surface the rejoin state, while routine connection errors still retry.
it.each(['DEVICE_REENROLLMENT_REQUIRES_APPROVAL', 'NETWORK_ERROR'])('classifies enterprise initial enrollment error %s', async code => {
  state.enterprise = true;
  state.official = true;
  const failure = Object.assign(new Error(code), { code });
  state.officialEnsure.mockRejectedValue(failure);
  const result = createAgentNetOrLegacySocket(() => 'device-link');
  if (code === 'NETWORK_ERROR') await expect(result).rejects.toBe(failure);
  else await expect(result).rejects.toBeInstanceOf(DeviceLinkRegistrationRemovedError);
});
// A still-valid cached certificate skips enrollment, so a failed first relay connection must also reveal confirmed removal.
it.each([true])('routes confirmed removal on a cached desktop identity (encrypted only=%s)', async (onlyEncrypted) => {
  state.official = true;
  state.onlyEncrypted = onlyEncrypted;
  state.owner = 'cached-removal-' + onlyEncrypted;
  const root = generateKeyPairSync('ed25519').privateKey;
  const identity = generateIdentity('device-a');
  const certificate = issueCertificate(root, { networkId: 'account:unit', subject: state.owner, identity, role: 'owner' });
  const api = new AgentNetClient('https://agent-net.example.test', identity, certificate, publicBytes(root));
  state.officialEnsure.mockResolvedValue(api);
  const directory = vi.spyOn(api, 'directory').mockRejectedValue(Object.assign(new Error('revoked'), { code: 'DEVICE_REVOKED' }));
  vi.spyOn(fs.promises, 'stat').mockRejectedValue(Object.assign(new Error('unit-cache-absent'), { code: 'ENOENT' }));
  vi.spyOn(fs.promises, 'readFile').mockResolvedValue(Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));
  vi.spyOn(fs, 'existsSync').mockReturnValue(true);
  const socket = Object.assign(new EventEmitter(), { close: vi.fn(), relayConnected: () => false });
  vi.spyOn(AgentNetWorkerSocket, 'open').mockResolvedValue(socket as unknown as AgentNetWorkerSocket);
  const legacy = vi.fn(() => 'device-link');
  await expect(createAgentNetOrLegacySocket(legacy)).rejects.toBeInstanceOf(DeviceLinkRegistrationRemovedError);
  expect(directory).toHaveBeenCalledOnce();
  expect(socket.close).toHaveBeenCalledOnce();
  expect(legacy).not.toHaveBeenCalled();
});
it('keeps the V1 credential, stores private keys only through the existing vault and derives stable keys across first-start races', () => {
  const root = generateKeyPairSync('ed25519').privateKey;
  const original = { credential: 'unit-test-not-a-real-credential', seed: root.export({ format: 'jwk' }).d! };
  state.secrets = original;
  const first = ensureOwnerAgentNetBootstrap(relayId, 'Private network');
  expect(first.rootPublicKey).toBe(publicBytes(root));
  expect(JSON.stringify(first)).not.toContain('PRIVATE KEY'); expect(JSON.stringify(first)).not.toContain('PrivateKey');
  expect(state.secrets.credential).toBe(original.credential); expect(state.secrets.seed).toBe(original.seed);
  expect(state.secrets.agentNet.signingPrivateKey).toContain('PRIVATE KEY');
  state.secrets = { ...original }; // Another process saw the old file before the first writer committed.
  const second = ensureOwnerAgentNetBootstrap(relayId, 'Private network');
  expect(second.ownerCertificate.signingKey).toBe(first.ownerCertificate.signingKey);
  expect(second.ownerCertificate.transportKey).toBe(first.ownerCertificate.transportKey);
  expect(currentAgentNetClient()?.identity.deviceId).toBe('device-a');
  state.onlyEncrypted = true; expect(agentNetAllowsLegacy()).toBe(false);
  state.onlyEncrypted = false;
});
it('rejects account-boundary changes and corrupted keys without replacing existing identity', () => {
  const root = generateKeyPairSync('ed25519').privateKey;
  state.secrets = { credential: 'unit-test-not-a-real-credential', seed: root.export({ format: 'jwk' }).d! };
  ensureOwnerAgentNetBootstrap(relayId, 'Private network'); state.writes = [];
  state.owner = 'another-membership';
  expect(() => ensureOwnerAgentNetBootstrap(relayId, 'Private network')).toThrow('AGENT_NET_IDENTITY_MISMATCH');
  state.owner = 'membership-a'; state.secrets.agentNet.signingPrivateKey = 'unit-only-invalid-pem';
  expect(() => ensureOwnerAgentNetBootstrap(relayId, 'Private network')).toThrow();
  expect(state.writes).toHaveLength(0);
  state.pending = true; expect(currentAgentNetClient()).toBeNull();
});
// Unit: two real route-factory attempts finish out of order. The old attempt
// previously replaced the current transport before DeviceLinkClient discarded it.
it('keeps the newest completed transport when an older factory finishes late', async () => {
  state.secrets = { credential: 'unit', seed: generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' }).d! };
  state.onlyEncrypted = false;
  ensureOwnerAgentNetBootstrap(relayId, 'unit');
  vi.spyOn(fs.promises, 'stat').mockRejectedValue(Object.assign(new Error('unit-cache-absent'), { code: 'ENOENT' }));
  vi.spyOn(fs.promises, 'readFile').mockResolvedValue(Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));
  vi.spyOn(fs, 'existsSync').mockReturnValue(true);
  const make = (rttMs: number) => {
    const socket = new EventEmitter() as any;
    socket.peerSnapshot = () => ({ path: 'relay', rttMs });
    socket.close = vi.fn(() => socket.emit('close', 1000));
    return socket;
  };
  const old = make(1), newer = make(2);
  let release!: (value: any) => void;
  const open = vi.spyOn(AgentNetWorkerSocket, 'open')
    .mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
    .mockResolvedValueOnce(newer);
  const first = createAgentNetAppSocket().catch(error => error);
  await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
  expect(await createAgentNetAppSocket()).toBe(newer);
  release(old);
  expect((await first).message).toBe('AGENT_NET_CONNECTION_SUPERSEDED');
  expect(old.close).toHaveBeenCalledOnce();
  expect(agentNetPeerSnapshot('peer')).toEqual({ path: 'relay', rttMs: 2 });
  newer.close();
});

// Unit: production /info → transport wiring. HTTPS and UDP may be published on
// separate load balancers; relays without a valid stunHost keep the API host.
it.each([
  [{ udpPort: 3479, stunHost: 'agent-net-stun.example.test' }, 'agent-net-stun.example.test:3479'],
  [{ udpPort: 3479 }, 'api'],
  [{ udpPort: 3479, stunHost: 'agent-net-stun.example.test:9' }, 'api'],
  [{ stunHost: 'agent-net-stun.example.test' }, null],
])('queries STUN at the host advertised by /info: %j', async (info, expected) => {
  state.secrets = { credential: 'unit', seed: generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' }).d! };
  ensureOwnerAgentNetBootstrap(relayId, 'unit');
  const base = currentAgentNetClient()!.base;
  vi.spyOn(fs.promises, 'stat').mockRejectedValue(Object.assign(new Error('unit-cache-absent'), { code: 'ENOENT' }));
  vi.spyOn(fs.promises, 'readFile').mockResolvedValue(Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));
  vi.spyOn(fs, 'existsSync').mockReturnValue(true);
  vi.mocked(outboundFetch).mockImplementation(async (url) => Response.json(String(url) === base + '/api/agent-net/info' ? info : {}));
  const socket = Object.assign(new EventEmitter(), { close: vi.fn() });
  socket.close.mockImplementation(() => socket.emit('close', 1000));
  const open = vi.spyOn(AgentNetWorkerSocket, 'open')
    .mockResolvedValue(socket as unknown as Awaited<ReturnType<typeof AgentNetWorkerSocket.open>>);
  try {
    expect(await createAgentNetAppSocket()).toBe(socket);
    const server = expected === 'api' ? new URL(base).hostname + ':3479' : expected;
    expect(open.mock.calls[0][0].stunServers).toEqual(server ? [server] : []);
  } finally { socket.close(); vi.mocked(outboundFetch).mockReset(); }
});

// 2026-11-17 审查：刚唤醒、刚换网时 /info 常常取不到，这条连接原来一直没有 STUN 和 UDP 中转（只走 443）；取不到时沿用上次的，
// 服务明确回答没有 UDP 时不再沿用。
it('keeps the last UDP server of the service when /info cannot be read, and drops it once the service says there is none', async () => {
  state.secrets = { credential: 'unit', seed: generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' }).d! };
  ensureOwnerAgentNetBootstrap(relayId, 'unit');
  const base = currentAgentNetClient()!.base;
  vi.spyOn(fs.promises, 'stat').mockRejectedValue(Object.assign(new Error('unit-cache-absent'), { code: 'ENOENT' }));
  vi.spyOn(fs.promises, 'readFile').mockResolvedValue(Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));
  vi.spyOn(fs, 'existsSync').mockReturnValue(true);
  const open = vi.spyOn(AgentNetWorkerSocket, 'open');
  const connect = async (info: () => Promise<Response>) => {
    vi.mocked(outboundFetch).mockImplementation(async (url) => (String(url) === base + '/api/agent-net/info' ? info() : Response.json({})));
    const socket = Object.assign(new EventEmitter(), { close: vi.fn() });
    socket.close.mockImplementation(() => socket.emit('close', 1000));
    open.mockResolvedValueOnce(socket as unknown as Awaited<ReturnType<typeof AgentNetWorkerSocket.open>>);
    try { await createAgentNetAppSocket(); return open.mock.lastCall![0]; } finally { socket.close(); vi.mocked(outboundFetch).mockReset(); }
  };
  const udp = 'agent-net-stun.example.test:3479';
  expect((await connect(async () => Response.json({ udpPort: 3479, stunHost: 'agent-net-stun.example.test' }))).stunServers).toEqual([udp]);
  const afterWake = await connect(async () => { throw new TypeError('fetch failed'); });
  expect([afterWake.stunServers, afterWake.relayUdpServer]).toEqual([[udp], udp]);
  expect((await connect(async () => Response.json({}))).stunServers).toEqual([]);
  expect((await connect(async () => { throw new TypeError('fetch failed'); })).stunServers).toEqual([]);
});

it('keeps a healthy socket when early renewal returns the unchanged valid certificate', async () => {
  const root = generateKeyPairSync('ed25519').privateKey;
  state.secrets = { credential: 'unit', seed: root.export({ format: 'jwk' }).d! };
  ensureOwnerAgentNetBootstrap(relayId, 'unit');
  const previous = currentAgentNetClient()!;
  const certificate = issueCertificate(root, { networkId: 'account:unit-network', subject: previous.certificate.subject,
    identity: previous.identity, role: 'owner', now: Date.now() - 13.5 * 24 * 60 * 60_000 });
  state.officialApi = new AgentNetClient(previous.base, previous.identity, certificate, previous.rootPublicKey);
  state.official = true; state.officialEnsure.mockResolvedValue(state.officialApi);
  vi.spyOn(fs.promises, 'stat').mockRejectedValue(Object.assign(new Error('absent'), { code: 'ENOENT' }));
  vi.spyOn(fs.promises, 'readFile').mockResolvedValue(Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));
  vi.spyOn(fs, 'existsSync').mockReturnValue(true);
  vi.mocked(outboundFetch).mockResolvedValue(Response.json({}));
  const socket = new EventEmitter() as any;
  socket.close = vi.fn(() => socket.emit('close', 1000)); socket.replaceClient = vi.fn(async () => {});
  socket.relayConnected = () => true;
  vi.spyOn(AgentNetWorkerSocket, 'open').mockResolvedValue(socket);
  vi.useFakeTimers();
  try {
    expect(await createAgentNetAppSocket()).toBe(socket);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.officialEnsure).toHaveBeenCalledTimes(2);
    expect(socket.replaceClient).not.toHaveBeenCalled();
    expect(socket.close).not.toHaveBeenCalled();
  } finally { socket.close(); }
});

it.each(['unit', ''])('never queries official STUN endpoints on a self-hosted relay (credential=%j) and forwards valid CINDY_AGENT_NET_UDP_PORT', async (credential) => {
  state.official = false;
  state.relayCredential = credential;
  state.secrets = { credential, seed: generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' }).d! };
  ensureOwnerAgentNetBootstrap(relayId, 'unit');
  const base = currentAgentNetClient()!.base;
  const requestedUrls: string[] = [];
  vi.spyOn(fs.promises, 'stat').mockRejectedValue(Object.assign(new Error('absent'), { code: 'ENOENT' }));
  vi.spyOn(fs.promises, 'readFile').mockResolvedValue(Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));
  vi.spyOn(fs, 'existsSync').mockReturnValue(true);
  vi.mocked(outboundFetch).mockImplementation(async (url) => {
    requestedUrls.push(String(url));
    if (String(url) === base + '/api/agent-net/info') {
      return Response.json({ protocolVersion: 2, mode: 'self-hosted', udpPort: 3479, stunHost: 'self-hosted.example.test', features: [] });
    }
    return Response.json({});
  });
  process.env[AGENT_NET_UDP_PORT_ENV] = credential === 'unit' ? '41641' : '99999';
  const socket = Object.assign(new EventEmitter(), { close: vi.fn() });
  socket.close.mockImplementation(() => socket.emit('close', 1000));
  const open = vi.spyOn(AgentNetWorkerSocket, 'open').mockResolvedValue(socket as unknown as AgentNetWorkerSocket);
  try {
    await createAgentNetAppSocket();
    expect(requestedUrls).toEqual([base + '/api/agent-net/info']);
    expect(requestedUrls.some((url) => url.includes('cindy.app') || url.includes('cindy.com.cn'))).toBe(false);
    expect(open.mock.calls[0][0].stunServers).toEqual(['self-hosted.example.test:3479']);
    expect(open.mock.calls[0][0].bindPort).toBe(credential === 'unit' ? 41641 : undefined);
  } finally { socket.close(); vi.mocked(outboundFetch).mockReset(); }
});
