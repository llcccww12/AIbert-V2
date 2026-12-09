import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const feature = vi.hoisted(() => ({ enabled: true }));
vi.mock('@aibert/maker-shared/aibert-make-feature', () => ({
  get AIBERT_MAKE_ENABLED() {
    return feature.enabled;
  },
}));

import { aibertMakeState } from '../aibertMakeState';
import { getDataOwnerGeneration, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { AIbertMakeGlobalState, MakeDoctorReport } from '../../../shared/aibertMakeDoctor';

const subscriptions: Array<() => void> = [];
let push: (state: AIbertMakeGlobalState) => void;
let resolve: (state: AIbertMakeGlobalState) => void;
let api: {
  getCindyMakeState: ReturnType<typeof vi.fn>;
  onCindyMakeState: ReturnType<typeof vi.fn>;
  manageCindyMakeTask: ReturnType<typeof vi.fn>;
};
beforeEach(() => {
  feature.enabled = true;
  setDataOwnerGeneration('make-state-owner');
  api = {
    getCindyMakeState: vi.fn(
      () =>
        new Promise<AIbertMakeGlobalState>((done) => {
          resolve = done;
        }),
    ),
    onCindyMakeState: vi.fn((listener) => {
      push = listener;
      return vi.fn();
    }),
    manageCindyMakeTask: vi.fn(async () => undefined),
  };
  vi.stubGlobal('window', { electronAPI: api });
});
afterEach(() => {
  subscriptions.splice(0).forEach((unsubscribe) => unsubscribe());
  vi.unstubAllGlobals();
});
function subscribe() {
  const listener = vi.fn();
  subscriptions.push(aibertMakeState.subscribe(listener));
  return listener;
}

function taskReport(sessionId: string): MakeDoctorReport {
  return {
    runId: sessionId + '-run',
    platform: 'win32',
    arch: 'x64',
    checks: [],
    status: 'completed',
    task: { sessionId, phase: 'completed', sessionStatus: 'active' },
  };
}

describe('read-only Main Cindy Make state', () => {
  it('tracks native task activity without changing the snapshot for irrelevant progress', () => {
    subscribe();
    const preparing = taskReport('preparing');
    preparing.status = 'running';
    push({ tasks: { preparing }, personalBuildSessionIds: ['building'] });
    const running = aibertMakeState.getRunningSessionIds();
    expect([...running].sort()).toEqual(['building', 'preparing']);
    push({
      tasks: { preparing: { ...preparing, task: { ...preparing.task!, dependencies: { added: 3 } } } },
      personalBuildSessionIds: ['building'],
    });
    expect(aibertMakeState.getRunningSessionIds()).toBe(running);
    push({ tasks: { preparing: { ...preparing, status: 'completed' } } });
    expect(aibertMakeState.getRunningSessionIds().size).toBe(0);
    push({ personalBuildSessionIds: ['building'] });
    setDataOwnerGeneration('other-build-owner');
    expect(aibertMakeState.getRunningSessionIds().size).toBe(0);
  });
  it('shares one subscription between Settings, task cards and the sidebar', () => {
    const first = subscribe();
    const second = subscribe();
    const state: AIbertMakeGlobalState = {
      source: { status: 'preparing', path: '/source', phase: 'installing' },
    };
    push(state);
    expect(api.onCindyMakeState).toHaveBeenCalledOnce();
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
    expect(aibertMakeState.getSnapshot()).toBe(state);
  });

  it('never replaces newer progress with a stale initial read', async () => {
    subscribe();
    const state: AIbertMakeGlobalState = { source: { status: 'ready', path: '/source' } };
    push(state);
    resolve({ source: { status: 'preparing', path: '/source' } });
    await Promise.resolve();
    expect(aibertMakeState.getSnapshot()).toBe(state);
    expect(aibertMakeState.isLoaded()).toBe(true);
  });

  it('rejects late responses from a disconnected view', async () => {
    subscribe();
    const oldResolve = resolve;
    subscriptions.pop()!();
    subscribe();
    const state: AIbertMakeGlobalState = { source: { status: 'ready', path: '/source' } };
    push(state);
    oldResolve({ source: { status: 'missing', path: '/old' } });
    await Promise.resolve();
    expect(aibertMakeState.getSnapshot()).toBe(state);
  });

  it('rejects stale account pushes and reconnects with an empty account snapshot', async () => {
    subscribe();
    const oldPush = push;
    const oldOwner = getDataOwnerGeneration();
    setDataOwnerGeneration('other-owner');
    subscribe();
    expect(aibertMakeState.getSnapshot()).toEqual({});
    oldPush({ source: { status: 'ready', path: '/old' } });
    push({
      source: { status: 'ready', path: '/old' },
      ownerStamp: { dataOwnerId: oldOwner.dataOwnerId, ownerGeneration: oldOwner.generation },
    });
    expect(aibertMakeState.getSnapshot()).toEqual({});
    resolve({ source: { status: 'missing', path: '/current' } });
    await Promise.resolve();
    expect(aibertMakeState.getSnapshot().source?.path).toBe('/current');
  });

  it.each(['delete', 'finish'] as const)(
    'applies a successful %s to all subscribers only after Main acknowledges it',
    async (action) => {
      const listener = subscribe();
      const otherTask = taskReport('other');
      const source: AIbertMakeGlobalState['source'] = { status: 'ready', path: '/source' };
      const otherAction = { action: 'delete' as const, status: 'running' as const };
      const state: AIbertMakeGlobalState = {
        tasks: { target: taskReport('target'), other: otherTask },
        taskActions: { target: { action, status: 'running' }, other: otherAction },
        source,
      };
      push(state);
      let complete!: () => void;
      api.manageCindyMakeTask.mockImplementationOnce(
        () =>
          new Promise<void>((done) => {
            complete = done;
          }),
      );
      const operation = aibertMakeState.manageTask('target', action);
      expect(api.manageCindyMakeTask).toHaveBeenCalledWith('target', action);
      expect(aibertMakeState.getSnapshot()).toBe(state);
      listener.mockClear();
      complete();
      await operation;
      expect(aibertMakeState.getSnapshot()).toEqual({
        tasks: { other: otherTask },
        taskActions: { other: otherAction },
        source,
      });
      expect(listener).toHaveBeenCalledOnce();
    },
  );

  it.each(['refresh', 'reconnect'] as const)(
    'does not restore a completed task from a late %s read',
    async (read) => {
      subscribe();
      const stale: AIbertMakeGlobalState = {
        tasks: { target: taskReport('target') },
        taskActions: { target: { action: 'delete', status: 'running' } },
      };
      push(stale);
      let refresh: Promise<void> | undefined;
      if (read === 'reconnect') {
        subscriptions.pop()!();
        subscribe();
      } else {
        refresh = aibertMakeState.refresh();
      }
      await aibertMakeState.manageTask('target', 'delete');
      resolve(stale);
      await refresh;
      expect(aibertMakeState.getSnapshot().tasks).toBeUndefined();
      expect(aibertMakeState.getSnapshot().taskActions).toEqual({});
    },
  );

  it('keeps a failed cleanup in the list for retry', async () => {
    subscribe();
    const state: AIbertMakeGlobalState = { tasks: { target: taskReport('target') } };
    push(state);
    api.manageCindyMakeTask.mockRejectedValueOnce(new Error('directoryBusy'));
    await expect(aibertMakeState.manageTask('target', 'delete')).rejects.toThrow('directoryBusy');
    expect(aibertMakeState.getSnapshot()).toBe(state);
  });

  it('ignores an old account cleanup acknowledgement after reconnecting', async () => {
    subscribe();
    let complete!: () => void;
    api.manageCindyMakeTask.mockImplementationOnce(
      () =>
        new Promise<void>((done) => {
          complete = done;
        }),
    );
    const operation = aibertMakeState.manageTask('target', 'delete');
    setDataOwnerGeneration('another-owner');
    subscribe();
    const next: AIbertMakeGlobalState = { tasks: { target: taskReport('target') } };
    push(next);
    complete();
    await operation;
    expect(aibertMakeState.getSnapshot()).toBe(next);
  });

  // 启动日志回归：AIBERT_MAKE_ENABLED=false 时渲染进程仍订阅了 aibertMakeState，
  // 导致主进程 app:get-aibert-make-state 在每次启动抛出 UNSUPPORTED_CAPABILITY 错误。
  it('skips IPC subscription and reads when Cindy Make is disabled', async () => {
    feature.enabled = false;
    subscribe();
    await aibertMakeState.refresh();
    expect(api.onCindyMakeState).not.toHaveBeenCalled();
    expect(api.getCindyMakeState).not.toHaveBeenCalled();
    expect(aibertMakeState.getSnapshot()).toEqual({});
    expect(aibertMakeState.isLoaded()).toBe(false);
  });
});
