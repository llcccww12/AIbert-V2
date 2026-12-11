// @vitest-environment jsdom

/**
 * 测试价值
 * - 生产入口与可观察结果：伙伴聊天头部的近况按钮（BotGlanceButton）。主人看到的电脑行、点待办后输入框收到的
 *   引用、右键删除与撤销、输出内容的打开，以及到期红点何时亮、何时灭。
 * - Bug／规则依据：docs/product-rules/bot-runtime.md「伙伴近况」；近况取代右侧栏工作台后，待办不再有
 *   行内按钮（点一条只交给对话），切电脑并进这里。
 * - 现有覆盖缺口：这是新入口；头部测试只验证按钮存在，不覆盖浮层内的行为。
 * - 「帮我查查」与「每天帮我查一次」：空待办收起；有待办时紧凑检查动作走普通发送，关闭每天检查经原宿主入口停用。
 * - 最小失败输入：一条今天到期的待办 + 一份带成品文件的委派 + Cindy 在另一台在线、一台离线的电脑上。
 * - tier：unit（jsdom 渲染真实组件，宿主 API 用内存 fake）。
 * - 实测耗时：见 PR（pnpm --dir apps/desktop exec vitest run 本文件）。
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotChatIdentity } from '../BotSessionContentHeader';
import { registerInboxCompletion } from '@/features/cc-agent/sidebar/taskInboxActions';

const h = vi.hoisted(() => ({
  navigate: vi.fn(),
  patchMeta: vi.fn(),
  insert: vi.fn(),
  toastInfo: vi.fn(),
  toastError: vi.fn(),
  local: [] as Array<Record<string, unknown>>,
  remote: [] as Array<Record<string, unknown>>,
  delegations: [] as Array<Record<string, unknown>>,
  send: vi.fn(async () => true),
  sessions: [] as Array<Record<string, unknown>>,
  remoteSessions: [] as Array<Record<string, unknown>>,
  refs: [] as Array<Record<string, unknown>>,
  statuses: new Map(),
  attention: new Map(),
  localActivity: new Map(),
  remoteActivity: new Map(),
  remoteFailed: new Set<string>(),
  remoteQuestions: new Set<string>(),
  pendingSnoozes: new Map<string, string | null>(),
  scopes: [] as Array<Record<string, unknown>>,
  pin: vi.fn(),
  openExternal: vi.fn(),
  homeTargets: [] as Array<Record<string, unknown>>,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && 'count' in options ? `${key}:${String(options.count)}` : key,
    i18n: { language: 'en' },
  }),
}));
vi.mock('react-router-dom', () => ({ useNavigate: () => h.navigate }));
vi.mock('@/lib/toast', () => ({ toast: { info: h.toastInfo, error: h.toastError } }));
vi.mock('@/lib/orcaSessionIdentity', () => ({ resolveSessionRoute: async (id: string) => `/cc-agent/${id}` }));
vi.mock('@/lib/makerChatStore', () => ({ makerChatStore: { sendMessage: h.send } }));
vi.mock('@/lib/sessionService', () => ({
  get: async (id: string) => ({ id, model: 'm', effort: 'high', permissionMode: 'auto', workingDir: '/w' }),
  patchMeta: h.patchMeta,
}));
vi.mock('../BotAvatar', () => ({ BotAvatar: () => <span data-testid="bot-avatar" /> }));
vi.mock('../BotHomeComputerSetting', () => ({
  HomeSwitchConfirm: () => null,
  useCompanionHomeSwitch: () => ({
    home: 'local', homeName: 'This computer', choices: { mode: 'ready', targets: h.homeTargets },
    choicesFailed: false, movable: true, load: vi.fn(), targetName: (target: { name: string }) => target.name,
    setError: vi.fn(), setPending: vi.fn(),
  }),
}));
vi.mock('../botStore', () => ({ useBotProfiles: () => h.local, useBotUnreadCounts: () => ({}) }));
vi.mock('../useRemoteBots', () => ({ useRemoteBots: () => h.remote, useRemoteCindyIds: () => new Set<string>() }));
vi.mock('@/features/device-link/refreshRemoteSessions', () => ({ refreshRemoteDeviceSessions: async () => 'done' }));
vi.mock('@/hooks/useCCSessions', () => ({ useCCSessions: () => ({ sessions: h.sessions }) }));
vi.mock('@/features/device-link/remoteProjectsStore', () => ({
  useRemoteProjectSessions: () => h.remoteSessions,
  useRemoteFailedScheduleRows: () => h.remoteFailed,
  remoteProjectsStore: { getSessionDeviceId: (id: string) => h.remoteSessions.find(task => task.id === id)?.deviceLinkDeviceId,
    getDeviceSessions: () => h.remoteSessions, pinSessionOrigin: h.pin },
}));
vi.mock('../botFollowScopes', async importOriginal => {
  const actual = await importOriginal<typeof import('../botFollowScopes')>();
  return { ...actual, useTaskCreatorIndex: () => new Map(h.scopes.map(scope => [
    typeof scope.botId === 'string'
      ? `creator:${actual.taskBotKey({ id: scope.botId, deviceId: String(scope.deviceId) })}`
      : JSON.stringify([scope.deviceId ?? null, scope.sessionId]),
    new Set([JSON.stringify([null, 'bot-1'])]),
  ])) };
});
vi.mock('@/lib/sessionAttentionStore', () => ({ useSessionAttentionKinds: () => h.attention }));
vi.mock('@/state/agentIslandActivity', () => ({ useAgentIslandActivityMap: () => h.localActivity }));
vi.mock('@/features/device-link/offlineInboxIntentsStore', async importOriginal => ({
  ...await importOriginal<typeof import('@/features/device-link/offlineInboxIntentsStore')>(),
  getOfflineInboxIntent: (_deviceId: string, id: string) => h.pendingSnoozes.has(id)
    ? { kind: 'snooze', snoozedUntil: h.pendingSnoozes.get(id) } : undefined,
}));
vi.mock('@/features/device-link/remoteSessionActivityStore', () => ({
  getRemoteSessionActivity: (id: string, deviceId: string) => h.remoteActivity.get(`${deviceId}:${id}`),
  useRemoteSessionActivityRevision: () => 0,
}));
vi.mock('@/features/cc-agent/lib/orcaLeadWorkerAttention', () => ({
  useRemoteOrcaQuestionLeadRows: () => h.remoteQuestions,
}));
vi.mock('@/features/scheduler/lib/scheduleSessionBinding', () => ({ useActiveFollowUpSessions: () => new Set() }));
vi.mock('@/contexts/PrRefsContext', () => ({
  usePrActions: () => ({ registerPrConsumer: () => () => undefined }),
  usePrRefsForSessions: (ids: string[]) => h.refs.filter(ref => ids.includes(ref.sessionId as string)),
  usePrStatuses: () => ({ statuses: h.statuses, successfulStatuses: new Map() }),
}));
vi.mock('../botDelegationHistory', () => ({ useBotDelegationRecords: () => h.delegations }));
vi.mock('@/features/device-link/useDeviceLinkDeviceList', () => ({
  useDeviceLinkDeviceList: () => [{ deviceId: 'self', name: 'Mac-Studio', isSelf: true }],
}));

const { BotGlanceButton } = await import('../BotGlancePopover');

const openPath = vi.fn(async () => ({ ok: true }));

beforeEach(() => {
  h.sessions = []; h.remoteSessions = []; h.refs = []; h.scopes = []; h.statuses.clear(); h.attention.clear(); h.localActivity.clear(); h.remoteActivity.clear();
  h.pendingSnoozes.clear();
  h.remoteFailed.clear();
  h.remoteQuestions.clear();
  h.local = [];
  h.remote = [];
  h.delegations = [];
  h.homeTargets = [];
  window.localStorage.clear();
  (window as unknown as { electronAPI: unknown }).electronAPI = {
    localDb: { bots: { workbench: { followScopes: async () => h.scopes } } },
    maker: { onBotWorkbenchChanged: () => () => undefined },
    deviceLink: { invoke: vi.fn(), onRemotePush: () => () => undefined },
    openPath,
    openExternal: h.openExternal,
  };
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const bot = { id: 'bot-1', name: '葫芦', sessionId: 's1' };

async function openGlance(target: BotChatIdentity = bot) {
  render(<BotGlanceButton bot={target} cloudHome={false} />);
  fireEvent.click(screen.getByTestId('bot-glance-button'));
  return screen.findByTestId('bot-glance-popover');
}

describe('BotGlanceButton', () => {
  it('opens the correct task host, reads existing attention and deduplicates true PR outputs', async () => {
    const a = { id: 'task-a', title: 'Session title A', status: 'active', updatedAt: '2026-10-28T10:00:00Z' };
    const b = { id: 'task-b', title: 'Session title B', status: 'active', updatedAt: '2026-10-28T09:00:00Z', deviceLinkDeviceId: 'mini', deviceLinkDeviceName: 'Mac mini' };
    h.sessions = [a, { ...a, id: 'unrelated', title: 'Unrelated' }]; h.remoteSessions = [b];
    h.scopes = [{ sessionId: a.id }, { sessionId: b.id, deviceId: 'mini' }];
    h.attention.set(a.id, 'done'); h.attention.set(b.id, 'error');
    h.refs = [a,b].map((task, i) => ({ id: String(i), sessionId: task.id, owner: 'makecindy', repo: 'cindy', prNumber: 123, lastSeenAt: 2-i }));
    h.statuses.set('github:github.com/makecindy/cindy#123', { ok: true, status: 'merged', title: 'Actual PR title' });
    await openGlance();
    expect(screen.getAllByTestId('bot-glance-task')).toHaveLength(2);
    expect(screen.queryByText('Unrelated')).toBeNull();
    expect(screen.getAllByLabelText('bots.glance.unread')).toHaveLength(1);
    expect(screen.getAllByTestId('bot-glance-pr')).toHaveLength(1);
    expect(screen.getByText('Actual PR title')).toBeTruthy();
    fireEvent.click(screen.getByTestId('bot-glance-pr'));
    expect(h.openExternal).toHaveBeenCalledWith('https://github.com/makecindy/cindy/pull/123');
    fireEvent.click(screen.getByText('Session title B'));
    await waitFor(() => expect(h.navigate).toHaveBeenCalledWith('/cc-agent/task-b'));
    expect(h.pin).toHaveBeenCalledWith('mini', 'task-b');
  });

  // Tier 1: earlier the glance mixed running work and tasks awaiting the user.
  it('groups partner tasks by their live local or remote state and keeps archived history visible', async () => {
    const base = { status: 'active', updatedAt: '2026-10-28T10:00:00Z' };
    h.sessions = [
      { ...base, id: 'local', title: 'Waiting for approval' },
      { ...base, id: 'history', title: 'Archived result', status: 'archived' },
    ];
    h.remoteSessions = [{ ...base, id: 'remote', title: 'Remote task running', deviceLinkDeviceId: 'mini' }];
    h.scopes = [{ sessionId: 'local' }, { sessionId: 'history' }, { sessionId: 'remote', deviceId: 'mini' }];
    h.localActivity.set('local', { phase: 'needs-interaction' });
    h.remoteActivity.set('mini:remote', { phase: 'running' });
    await openGlance();

    const tasksUnder = (label: string) => within(screen.getByRole('heading', { name: label }).closest('section')!);
    expect(tasksUnder('ccAgent.sidebar.inbox.inbox').getByText('Waiting for approval')).toBeTruthy();
    expect(tasksUnder('ccAgent.sidebar.inbox.working').getByText('Remote task running')).toBeTruthy();
    expect(tasksUnder('bots.glance.recentTasks').getByText('Archived result')).toBeTruthy();
  });

  it('keeps remote failures and unanswered worker questions in the partner inbox without live activity', async () => {
    const base = { status: 'active', deviceLinkDeviceId: 'mini', updatedAt: '2026-10-28T10:00:00Z' };
    const routine = { ...base, source: 'bot', companion: { id: 'bot-1', role: 'routine' } };
    const failed = { ...routine, id: 'failed', title: 'Remote automation failed' };
    const waiting = { ...routine, id: 'question', title: 'Remote worker awaiting a reply' };
    h.remoteSessions = [failed, waiting];
    h.scopes = [{ botId: 'bot-1', deviceId: 'mini' }];
    h.remoteFailed.add('mini:failed');
    h.remoteQuestions.add('mini:question');
    await openGlance();
    const inbox = within(screen.getByRole('heading', { name: 'ccAgent.sidebar.inbox.inbox' }).closest('section')!);
    expect(inbox.getByText(failed.title)).toBeTruthy();
    expect(inbox.getByText(waiting.title)).toBeTruthy();
  });

  // Unit: the remote list already projects queued snoozes, but the real partner inbox
  // used to force canceled or expired rows into a later section while the host was offline.
  it('returns canceled and expired offline snoozes to the partner inbox', async () => {
    const base = { status: 'active', deviceLinkDeviceId: 'mini', updatedAt: '2026-10-28T10:00:00Z' };
    const canceled = { ...base, id: 'canceled', title: 'Canceled snooze', snoozedUntil: null };
    const expired = { ...base, id: 'expired', title: 'Expired snooze', snoozedUntil: '2000-01-01T00:00:00Z' };
    h.remoteSessions = [canceled, expired];
    h.scopes = [canceled, expired].map(task => ({ sessionId: task.id, deviceId: 'mini' }));
    h.pendingSnoozes.set(canceled.id, canceled.snoozedUntil);
    h.pendingSnoozes.set(expired.id, expired.snoozedUntil);
    await openGlance();
    const inbox = within(screen.getByRole('heading', { name: 'ccAgent.sidebar.inbox.inbox' }).closest('section')!);
    expect(inbox.getByText(canceled.title)).toBeTruthy();
    expect(inbox.getByText(expired.title)).toBeTruthy();
  });

  // Tier 1: activate the actual partner controls, with an ordinary inbox handler and mocked host.
  it('dispatches completion with the exact host row and lets the owner defer a pending task', async () => {
    const task = { id: 'pending', title: 'Review result', status: 'active', updatedAt: '2026-10-28T10:00:00Z' };
    h.sessions = [task];
    h.scopes = [{ sessionId: task.id }];
    h.patchMeta.mockImplementation(async (_id: string, patch: { snoozedUntil: string }) => ({ ...task, ...patch }));
    const { promise, resolve } = Promise.withResolvers<void>();
    const complete = vi.fn(() => promise);
    const unregister = registerInboxCompletion(complete);

    try {
      await openGlance();
      const done = screen.getByRole('button', { name: 'ccAgent.sidebar.inbox.complete' });
      fireEvent.click(done);
      fireEvent.click(done);
      expect(complete).toHaveBeenCalledExactlyOnceWith(task, expect.any(Function));
      expect(h.navigate).not.toHaveBeenCalled();

      await act(async () => resolve());
      const snooze = screen.getByRole('button', { name: 'ccAgent.sidebar.inbox.snooze' });
      fireEvent.keyDown(snooze, { key: 'Enter' });
      fireEvent.click(await screen.findByRole('menuitem', { name: 'ccAgent.sidebar.inbox.indefinite' }));
      await waitFor(() => expect(h.patchMeta).toHaveBeenCalledExactlyOnceWith(
        task.id, { snoozedUntil: '9999-12-31T23:59:59.999Z' }, { kind: 'local' },
      ));
      expect(h.navigate).not.toHaveBeenCalled();
    } finally {
      act(unregister);
    }
  });

  it('lists Cindy on each computer: this one first, online ones selectable, offline ones folded', async () => {
    const cindy = { id: 'cindy-default', name: 'Cindy', templateId: 'cindy', status: 'active', sessionId: 's1' };
    h.local = [cindy];
    h.remote = [
      { id: 'cindy-default', name: 'Cindy', deviceId: 'mini', deviceName: 'Mac-mini', online: true, sessionId: 'r1' },
      { id: 'cindy-default', name: 'Cindy', deviceId: 'mbp', deviceName: 'Chris-MBP', online: false, sessionId: 'r2' },
    ];
    await openGlance(cindy);
    const names = () => screen.getAllByTestId('bot-glance-computer').map((row) => row.textContent);
    expect(names()[0]).toContain('bots.glance.runningHere');
    expect(names().some((text) => text?.includes('Chris-MBP'))).toBe(false);
    fireEvent.click(screen.getByText('bots.glance.offlineCount:1'));
    expect(names().some((text) => text?.includes('Chris-MBP'))).toBe(true);
    fireEvent.click(screen.getByText('Mac-mini'));
    expect(h.navigate).toHaveBeenCalledWith(expect.stringContaining('mini'));
  });

  // #13982 follow-up: a cloud target lacks project automation, while an old desktop can be updated.
  it.each([
    ['cloud-device-0123456789abcdef01234567', 'bots.cloud.projectUnavailableMeta'],
    ['old-laptop', 'bots.cloud.targetOutdatedMeta'],
  ])('shows the right limited-project hint for %s', async (deviceId, expected) => {
    h.homeTargets = [{ deviceId, name: 'Target computer', online: true, outdated: true }];
    render(<BotGlanceButton bot={bot} cloudHome />);
    fireEvent.click(screen.getByTestId('bot-glance-button'));
    const rows = await screen.findAllByTestId('bot-glance-computer');
    expect(rows.find(row => row.textContent?.includes('Target computer'))?.textContent).toContain(expected);
  });

  it("shows only this teammate's finished deliverables and opens them", async () => {
    h.delegations = [
      {
        id: 'd1', requestingBotId: 'bot-1', status: 'completed', title: 'Weekly report', childSessionId: 'c1',
        completedAt: Date.now(), updatedAt: Date.now(),
        artifacts: [
          { path: 'out/report.docx', absolutePath: '/w/out/report.docx', status: 'added' },
          { path: 'src/app.ts', absolutePath: '/w/src/app.ts', status: 'modified' },
          { path: 'old.pdf', absolutePath: '/w/old.pdf', status: 'deleted' },
        ],
      },
      { id: 'd2', requestingBotId: 'bot-1', status: 'failed', title: 'x', childSessionId: 'c2', completedAt: 1, updatedAt: 1,
        artifacts: [{ path: 'fail.pdf', absolutePath: '/w/fail.pdf', status: 'added' }] },
      { id: 'd3', requestingBotId: 'other', status: 'completed', title: 'y', childSessionId: 'c3', completedAt: 1, updatedAt: 1,
        artifacts: [{ path: 'theirs.pdf', absolutePath: '/w/theirs.pdf', status: 'added' }] },
    ];
    await openGlance();
    const outputs = screen.getAllByTestId('bot-glance-output');
    expect(outputs.map((row) => row.textContent)).toEqual([expect.stringContaining('report.docx')]);
    fireEvent.click(outputs[0]);
    await waitFor(() => expect(openPath).toHaveBeenCalledWith('/w/out/report.docx'));
  });

  // PR + file entries share one chronology and one fold; separate lists hid newer files below older PRs.
  it('mixes PRs and files by time with one shared show-more control', async () => {
    h.sessions = [{ id: 'task', title: 'Task', status: 'active' }];
    h.scopes = [{ sessionId: 'task' }];
    h.refs = [4, 2].map(at => ({ sessionId: 'task', owner: 'example', repo: 'app', prNumber: at, lastSeenAt: at }));
    for (const at of [4, 2]) h.statuses.set(`github:github.com/example/app#${at}`, { ok: true, status: 'merged', title: `PR title ${at}` });
    h.delegations = [3, 1].map(at => ({ id: `d${at}`, requestingBotId: 'bot-1', status: 'completed',
      title: 'Task', childSessionId: 'task', completedAt: at, updatedAt: at,
      artifacts: [{ path: `file-${at}.pdf`, absolutePath: `/w/file-${at}.pdf`, status: 'added' }] }));
    const popover = await openGlance();
    const rows = () => [...popover.querySelectorAll('[data-testid="bot-glance-pr"], [data-testid="bot-glance-output"]')]
      .map(row => row.querySelector('[title]')?.getAttribute('title'));
    expect(rows()).toEqual(['PR title 4', 'file-3.pdf', 'PR title 2']);
    expect(screen.getAllByText('bots.glance.showMore')).toHaveLength(1);
    fireEvent.click(screen.getByText('bots.glance.showMore'));
    expect(rows()).toEqual(['PR title 4', 'file-3.pdf', 'PR title 2', 'file-1.pdf']);
    fireEvent.click(screen.getByText('bots.glance.showLess'));
    expect(rows()).toHaveLength(3);
  });
});
