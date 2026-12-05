import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ key: 'account:1', endpoint: 'https://relay.example.test', authenticated: true, boundary: false, accountId: 'owner', region: 'global', token: 'test-old-token' }));
const http = vi.hoisted(() => vi.fn());
const v2 = vi.hoisted(() => ({ enabled: false, known: new Set<string>(), request: vi.fn(), rememberService: vi.fn(),
  rememberHost: vi.fn(), route: { v: 2, kind: 'shared-task', resourceId: 'pending-resource', server: 'https://private.example.test',
    networkId: 'private:unit', rootPublicKey: 'unit-root', hostDeviceId: 'host', region: 'global' } }));
vi.mock('../agentNetRuntime.js', () => ({ agentNetSelectionKey: () => v2.enabled ? 'private-v2' : 'legacy', isAgentNetActive: () => v2.enabled, agentNetAllowsLegacy: () => false }));
// Isolate the Agent-Net request and listing boundaries from the main adapter.
vi.mock('../agentNetSharing.js', () => ({
  selectedAgentNetSharingRoute: () => v2.enabled ? v2.route : null,
  agentNetSharingRoute: (_kind: string, id: string) => v2.known.has(id) ? { ...v2.route, resourceId: id } : null,
  listAgentNetSharedTasks: () => http('/api/device-link/shared-tasks'), agentNetSharingInvitation: () => null, joinAgentNetSharedTask: async () => null,
  rememberAgentNetSharingService: v2.rememberService,
  rememberAgentNetSharingHost: (_kind: string, id: string) => { v2.known.add(id); v2.rememberHost(id); },
  requestAgentNetSharing: v2.request,
  captureAgentNetSharingBoundaryClose: () => () => null,
  retireAgentNetSharingGuest: () => {},
}));
vi.mock('../../albertLogin.js', () => ({
  getAlbertSharingIdentity: () => state.authenticated && !state.boundary
    ? { origin: state.endpoint, accountId: state.accountId, machineId: 'unit-device' }
    : null,
}));
vi.mock('../../appSessionState.js', () => ({ activeOwnerScopeKey: () => state.key, isAppSessionBoundaryPending: () => state.boundary }));
vi.mock('../../authManager.js', () => ({ getAuthState: () => ({ isAuthenticated: state.authenticated, user: { name: 'Account Guest' } }),
  getCurrentUserId: () => state.accountId, getActiveAuthRealm: () => state.region, getAccessToken: () => state.token }));
vi.mock('../../clientEndpointsService.js', () => ({ getClientEndpoint: () => state.endpoint }));
vi.mock('../../serverApiClient.desktop.js', () => ({ serverApiFetch: http }));
import { captureSharedTaskBoundaryClose, forgetSharedTaskList, runWithSharedTaskCallerGuard, sharedTaskApi } from '../sharedTaskApi.js';

beforeEach(() => {
  state.key = 'account:1'; state.endpoint = 'https://relay.example.test'; state.authenticated = true; state.boundary = false;
  state.accountId = 'owner'; state.region = 'global'; state.token = 'test-old-token';
  http.mockReset();
  v2.enabled = false; v2.known.clear(); v2.request.mockReset(); v2.rememberService.mockReset(); v2.rememberHost.mockReset();
});
describe('sharedTask Main HTTP adapter', () => {
  // Public Main API: V2 creations and later mutations stay on their pinned
  // service even after the selection changes. Old tests only exercised V1.
  // Unit: no real network/storage; assertions observe actual adapter outputs.
  it('routes a new V2 task to its pinned management service', async () => {
    v2.enabled = true; v2.request.mockResolvedValueOnce({ sharedTaskId: 'v2-task', revision: 1 });
    await expect(sharedTaskApi.create('session', 'Task')).resolves.toMatchObject({ sharedTaskId: 'v2-task' });
    expect(v2.rememberService).toHaveBeenCalledOnce(); expect(v2.rememberHost).toHaveBeenCalledWith('v2-task');
    expect(http).not.toHaveBeenCalled();
    v2.enabled = false; v2.request.mockResolvedValueOnce({ sharedTaskId: 'v2-task', status: 'closed' });
    await expect(sharedTaskApi.close('v2-task')).resolves.toMatchObject({ status: 'closed' });
    expect(http).not.toHaveBeenCalled();
  });
  it('rejects another service before making any request', async () => {
    await expect(sharedTaskApi.join('https://other.example.test/shared-task/join#' + 'A'.repeat(43), 'Guest')).rejects.toThrow('REGION_MISMATCH');
    expect(http).not.toHaveBeenCalled();
  });
  it.each(['SHARED_TASK_HOST_LIMIT', 'SHARED_TASK_JOIN_LIMIT', 'SHARED_TASK_GUEST_LIMIT'])(
    'preserves %s through redaction and Electron error serialization', async (code) => {
      v2.enabled = true;
      v2.request.mockRejectedValueOnce(Object.assign(new Error('private server details'), { code }));
      await expect(sharedTaskApi.create('session', 'Task')).rejects.toThrow('[' + code + '] Shared task limit reached');
    });
  it('cannot capture another account or region, or a cleared credential', () => {
    expect(captureSharedTaskBoundaryClose('another', 'global')).toBeNull();
    expect(captureSharedTaskBoundaryClose('owner', 'cn')).toBeNull();
    state.token = '';
    expect(captureSharedTaskBoundaryClose('owner', 'global')).toBeNull();
    expect(http).not.toHaveBeenCalled();
  });
  it('rejects late success when logout happens after sending', async () => {
    v2.known.add('sharedTask');
    v2.request.mockImplementation(async () => {
      state.authenticated = false;
      return { sharedTaskId: 'sharedTask', status: 'closed' };
    });
    await expect(sharedTaskApi.close('sharedTask')).rejects.toThrow('account or region changed');
  });
});

// The host runtime and the guest directory both list shares; one request must
// serve both, without ever surviving a write or crossing an account boundary.
describe('sharedTask Main list reuse', () => {
  const listed = (id: string) => ({ sharedTasks: [{ sharedTaskId: id, sessionId: 'session', ownerAccountId: 'owner', hostDeviceId: 'desktop', title: 'Task', revision: 1 }] });
  const listCalls = () => http.mock.calls.filter(([path]) => path === '/api/device-link/shared-tasks').length;
  it('gives explicit helper queries fresh authority without contaminating UI caching or its caller scope', async () => {
    state.key = 'list-helper';
    http.mockResolvedValueOnce(listed('old')).mockResolvedValue(listed('new'));
    expect((await sharedTaskApi.list())[0]?.sharedTaskId).toBe('old');
    let current = true;
    const guard = () => { if (!current) throw new Error('caller changed'); };
    expect((await runWithSharedTaskCallerGuard(guard, () => sharedTaskApi.list()))[0]?.sharedTaskId).toBe('new');
    current = false;
    expect((await sharedTaskApi.list())[0]?.sharedTaskId).toBe('old');
    expect(listCalls()).toBe(2);
    await expect(runWithSharedTaskCallerGuard(guard, () => sharedTaskApi.list())).rejects.toThrow();
    expect(listCalls()).toBe(2);
  });
  it('shares concurrent and recent reads, but not across accounts or after a write', async () => {
    state.key = 'list-reuse:1';
    http.mockResolvedValue(listed('a'));
    v2.known.add('a');
    v2.request.mockResolvedValue({ sharedTaskId: 'a', status: 'closed' });
    const [first, second] = await Promise.all([sharedTaskApi.list(), sharedTaskApi.list()]);
    expect(second).toBe(first);
    await sharedTaskApi.list();
    expect(listCalls()).toBe(1);
    state.key = 'list-reuse:2';
    await sharedTaskApi.list();
    expect(listCalls()).toBe(2);
    await sharedTaskApi.close('a');
    await sharedTaskApi.list();
    expect(listCalls()).toBe(3);
  });
  it('does not reuse a read that overlaps an in-flight write, nor a failed read', async () => {
    state.key = 'list-reuse:3';
    let finishClose!: () => void;
    http.mockResolvedValue(listed('a'));
    v2.known.add('a');
    v2.request.mockImplementation(() => new Promise(resolve => {
      finishClose = () => resolve({ sharedTaskId: 'a', status: 'closed' });
    }));
    const closing = sharedTaskApi.close('a');
    await sharedTaskApi.list();
    finishClose(); await closing;
    await sharedTaskApi.list();
    expect(listCalls()).toBe(2);
    state.key = 'list-reuse:4';
    http.mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'NETWORK_ERROR' }));
    await expect(sharedTaskApi.list()).rejects.toThrow('DEVICE_LINK_NOT_CONNECTED');
    await expect(sharedTaskApi.list()).resolves.toHaveLength(1);
    expect(listCalls()).toBe(4);
  });
  it('makes a real request after an external event forgets the recent list', async () => {
    state.key = 'list-reuse:6';
    http.mockResolvedValue(listed('a'));
    await sharedTaskApi.list();
    forgetSharedTaskList();
    await sharedTaskApi.list();
    await sharedTaskApi.list();
    expect(listCalls()).toBe(2);
  });
  it('treats a cached list as stale after the clock moves backwards', async () => {
    state.key = 'list-reuse:5';
    http.mockResolvedValue(listed('a'));
    await sharedTaskApi.list();
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 3_600_000);
    try {
      await sharedTaskApi.list();
      expect(listCalls()).toBe(2);
    } finally { now.mockRestore(); }
  });
});
