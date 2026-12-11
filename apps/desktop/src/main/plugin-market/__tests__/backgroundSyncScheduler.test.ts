import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLUGIN_MARKET_PERIODIC_SYNC_MS, PluginMarketBackgroundSyncScheduler } from '../backgroundSyncScheduler';

// #14202: API tests verify the cooldown deadline, while these unit cases
// verify the production scheduler's background traffic and account boundary.
function setup() {
  vi.useFakeTimers({ now: 0 });
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  let activeScope = 'owner-a';
  let deadline = 60_000;
  const periodic = vi.fn();
  const retry = vi.fn();
  const scheduler = new PluginMarketBackgroundSyncScheduler({
    isScopeCurrent: scope => scope === activeScope,
    readRetryAt: () => deadline > Date.now() ? deadline : undefined,
    periodic,
    retry,
  });
  return {
    scheduler,
    periodic,
    retry,
    extend: (next: number) => { deadline = next; },
    changeOwner: () => { activeScope = 'owner-b'; },
  };
}

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Plugin market maintenance schedule', () => {
  it('coalesces repeated cooldown notifications and allows one delayed retry during continued limits', async () => {
    const { scheduler, retry, extend } = setup();
    expect(scheduler.scheduleRetry('owner-a', 'owner-ready')).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    extend(120_000);
    expect(scheduler.scheduleRetry('owner-a', 'resume')).toBe(true);
    await vi.advanceTimersByTimeAsync(105_999);
    expect(retry).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(retry).toHaveBeenCalledExactlyOnceWith('owner-a', 'owner-ready');

    extend(240_000);
    expect(scheduler.scheduleRetry('owner-a', 'owner-ready')).toBe(true);
    await vi.advanceTimersByTimeAsync(240_000);
    expect(retry).toHaveBeenCalledOnce();
  });

  it('does not retry after the target account has changed', async () => {
    const { scheduler, retry, changeOwner } = setup();
    scheduler.scheduleRetry('owner-a', 'periodic');
    changeOwner();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(retry).not.toHaveBeenCalled();
  });

  it('adds jitter to each periodic cycle and stops pending periodic work on dispose', async () => {
    const { scheduler, periodic } = setup();
    scheduler.start();
    scheduler.start();
    const delay = PLUGIN_MARKET_PERIODIC_SYNC_MS + 150_000;
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(periodic).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(periodic).toHaveBeenCalledOnce();
    scheduler.dispose();
    await vi.advanceTimersByTimeAsync(delay);
    expect(periodic).toHaveBeenCalledOnce();
  });
});
