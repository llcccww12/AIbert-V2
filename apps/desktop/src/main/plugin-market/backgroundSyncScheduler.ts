export const PLUGIN_MARKET_PERIODIC_SYNC_MS = 30 * 60_000;
const PERIODIC_JITTER_MS = 5 * 60_000;
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;
const MAX_COOLDOWN_DEFERRALS = 5;

type MarketSyncTrigger = 'owner-ready' | 'resume' | 'periodic';

interface MarketSyncPorts {
  isScopeCurrent(scope: string): boolean;
  readRetryAt(): number | undefined;
  periodic(): void;
  retry(scope: string, trigger: MarketSyncTrigger): void;
}

/** Desynchronize periodic maintenance across clients and allow one retry after each cooldown. */
export class PluginMarketBackgroundSyncScheduler {
  private periodicTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryScope: string | null = null;
  private retried = false;

  constructor(private readonly ports: MarketSyncPorts) {}

  start(): void {
    if (this.periodicTimer !== null) return;
    const delay = PLUGIN_MARKET_PERIODIC_SYNC_MS + Math.floor(Math.random() * PERIODIC_JITTER_MS);
    this.periodicTimer = setTimeout(() => {
      this.periodicTimer = null;
      if (this.retryTimer === null) this.retried = false;
      this.start();
      this.ports.periodic();
    }, delay);
    this.periodicTimer.unref?.();
  }

  /** True when a market cooldown owns recovery instead of the generic owner retry loop. */
  scheduleRetry(scope: string, trigger: MarketSyncTrigger): boolean {
    const retryAt = this.ports.readRetryAt();
    if (retryAt === undefined || !this.ports.isScopeCurrent(scope)) return false;
    if (this.retryScope !== scope) {
      this.resetRetry();
      this.retryScope = scope;
    }
    if (this.retried || this.retryTimer !== null) return true;

    const jitter = 2_000 + Math.floor(Math.random() * 28_000);
    const arm = (deadline: number, deferrals: number): void => {
      const delay = Math.min(MAX_TIMER_DELAY_MS, Math.max(0, deadline + jitter - Date.now()));
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        if (!this.ports.isScopeCurrent(scope)) return;
        const latest = this.ports.readRetryAt();
        if (latest !== undefined) {
          if (deferrals < MAX_COOLDOWN_DEFERRALS) arm(latest, deferrals + 1);
          else this.retried = true;
          return;
        }
        this.retried = true;
        this.ports.retry(scope, trigger);
      }, delay);
      this.retryTimer.unref?.();
    };
    arm(retryAt, 0);
    return true;
  }

  resetRetry(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryScope = null;
    this.retried = false;
  }

  dispose(): void {
    if (this.periodicTimer !== null) clearTimeout(this.periodicTimer);
    this.periodicTimer = null;
    this.resetRetry();
  }
}
