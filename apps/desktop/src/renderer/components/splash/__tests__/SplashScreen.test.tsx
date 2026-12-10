// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DbSlimmingStartupProgress } from '../../../../shared/localDbMaintenance';
import {
  initialDownloadProgress,
  type DownloadProgress,
} from '../../../../shared/downloadProgress';

/**
 * SplashScreen wave4 统一面板版测试(implementation-plan Step 3b WHAT1/WHAT3)。
 *
 * 承载 state-manifest slice=pr2b 的 Splash 行映射(六可见态 style 行 + 三失败
 * 弹窗 state 行 + splash-chain state/copy 行),测试名 = manifest testId。
 * 静态样式基准 = wave4 五帧(379:581/525/607/633/655,figma §10.3);
 * 文案 = 现网 splash.* / splash.tips.* key verbatim(t mock 回显 key,断言 key 名)。
 */

const mocks = vi.hoisted(() => ({
  splash: {
    phase: 'splash_checking' as string,
    isReturningSession: false,
    isDownloading: false,
    downloadProgress: 0,
    downloadInfo: { progress: 0 } as {
      progress: number;
      speed?: string;
      downloaded?: string;
      total?: string;
      download?: DownloadProgress;
    },
    resetSignal: 0,
    tipsText: null as string | null,
    tipsClickable: false,
    tipsDestructive: false,
    showManifestFailedDialog: false,
    showDownloadFailedDialog: false,
    showSpawnFailedDialog: false,
    updateVersion: undefined as string | undefined,
    onRetryManifest: vi.fn(),
    onRetryDownload: vi.fn(),
    onSpawnFailedDownload: vi.fn(),
    onTipsClick: vi.fn(),
    onTransitionEnd: vi.fn(),
    skipSplash: vi.fn(),
  },
  env: { step: undefined as 1 | 2 | undefined, totalSteps: undefined as 2 | undefined },
  coverHeld: false,
  handoff: {
    reportSplashExited: vi.fn(),
    reportSplashExitCompleted: vi.fn(),
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

// useSplash 模块整体 mock(避免传递性引入 AuthContext 重依赖;fixture helper 在
// 本测试中不使用——显示 phase 直接经 mocks.splash.phase 驱动,与 dev fixture 通道
// 的映射语义已由 useSplashFixture.test.ts 单独锚定)。
vi.mock('@/hooks/useSplash', () => ({
  useSplash: () => mocks.splash,
  readSplashPhaseFixture: () => null,
  splashPhaseForFixture: (value: string) =>
    value === 'failed' ? 'splash_failed' : `splash_${value}`,
  SPLASH_PHASE_FIXTURE_VALUES: [
    'checking_update',
    'updating',
    'update_done',
    'checking',
    'downloading',
    'failed',
    'manifest_failed',
    'download_failed',
    'spawn_failed',
  ],
}));

vi.mock('@/contexts/EnvCheckContext', () => ({
  useEnvCheck: () => ({ step: mocks.env.step, totalSteps: mocks.env.totalSteps }),
}));

vi.mock('@/contexts/AppShellCoverContext', () => ({
  useAppShellCover: () => ({ coverHeld: mocks.coverHeld, reportLocalDbGate: () => {} }),
}));

vi.mock('@/contexts/LoginHandoffContext', () => ({
  useLoginHandoff: () => mocks.handoff,
}));

vi.mock('@/components/title-bar/WindowControls', () => ({
  WindowControls: () => <div data-testid="window-controls" />,
}));

import { SplashScreen } from '../SplashScreen';

function setPhase(phase: string) {
  mocks.splash.phase = phase;
  mocks.splash.isDownloading = phase === 'splash_updating' || phase === 'splash_downloading';
  mocks.splash.showManifestFailedDialog = phase === 'splash_manifest_failed';
  mocks.splash.showDownloadFailedDialog = phase === 'splash_download_failed';
  mocks.splash.showSpawnFailedDialog = phase === 'splash_spawn_failed';
}

function renderSplash(phase: string) {
  setPhase(phase);
  return render(<SplashScreen />);
}

function installDatabaseCleanupApi(
  progress: DbSlimmingStartupProgress,
  cancelStartup = vi.fn(async () => ({ cancelled: true })),
) {
  let listener: ((next: DbSlimmingStartupProgress | null) => void) | null = null;
  (
    window as unknown as {
      electronAPI: {
        platform: string;
        localDb: {
          maintenance: {
            getStartupProgress: () => Promise<DbSlimmingStartupProgress | null>;
            cancelStartup: () => Promise<{ cancelled: boolean }>;
            onStartupProgress: (
              callback: (next: DbSlimmingStartupProgress | null) => void,
            ) => () => void;
          };
        };
      };
    }
  ).electronAPI = {
    platform: 'win32',
    localDb: {
      maintenance: {
        getStartupProgress: vi.fn(async () => progress),
        cancelStartup,
        onStartupProgress: vi.fn((callback) => {
          listener = callback;
          return vi.fn();
        }),
      },
    },
  };
  return { cancelStartup, emit: (next: DbSlimmingStartupProgress | null) => listener?.(next) };
}

function panel(): HTMLElement {
  return screen.getByTestId('splash-panel');
}

/** 常态等待(去卡片):星系原图配合可读状态。 */
function expectBrandWaitingView() {
  expect(screen.queryByTestId('splash-panel')).toBeNull();
  const indicator = screen.getByTestId('splash-loading-indicator');
  expect(indicator.getAttribute('role')).toBe('status');
  expect(indicator.querySelector('img[alt=""]')).toBeTruthy();
  expect(indicator.textContent).not.toBe('');
}

/** 详情态卡片(下载 / 维护 / 失败):悬浮在实时宇宙画布之上的深色磨砂卡片(跨模式 token)。 */
function expectDetailCard() {
  expect(screen.getByTestId('splash-brand-lockup')).toBeTruthy();
  const p = panel();
  expect(p.style.background).toContain('var(--settings-theme-auto-dark)');
  expect(p.style.boxShadow).toContain('var(--lightbox-toolbar-border)');
}

beforeEach(() => {
  mocks.env.step = undefined;
  mocks.env.totalSteps = undefined;
  mocks.splash.downloadProgress = 0;
  mocks.splash.downloadInfo = { progress: 0 };
  mocks.splash.resetSignal = 0;
  mocks.splash.isReturningSession = false;
  mocks.coverHeld = false;
  setPhase('splash_checking');
  document.documentElement.removeAttribute('data-splash-active');
  (window as unknown as { electronAPI: { platform: string } }).electronAPI = {
    platform: 'darwin',
  };
});

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-splash-active');
  vi.clearAllMocks();
});

describe('SplashScreen AIbert 极简启动页', () => {
  it('checking_update:常态去卡片 + 品牌锁组 + 现网 checkingUpdate 文案 + 细长进度条', () => {
    renderSplash('splash_checking_update');
    expectBrandWaitingView();
    expect(screen.getByText('splash.tips.checkingUpdate')).toBeTruthy();
    expect(screen.queryByTestId('splash-progress-track')).toBeNull();
  });

  it('updating:紧致卡片 + 进度条 token + 填充 + 明细行', () => {
    mocks.splash.downloadProgress = 38;
    mocks.splash.downloadInfo = {
      progress: 38,
      speed: '3.2 MB/s',
      downloaded: '24.8 MB',
      total: '65.3 MB',
    };
    renderSplash('splash_updating');
    expectDetailCard();
    expect(screen.getByText('splash.tips.updating')).toBeTruthy();

    const track = screen.getByTestId('splash-progress-track');
    expect(track.style.background).toContain('var(--lightbox-toolbar-hover-bg)');

    const fill = screen.getByTestId('splash-progress-fill');
    expect(fill.style.width).toBe('38%');
    expect(fill.style.background).toContain('var(--lightbox-toolbar-fg-hover)');

    const stats = screen.getByTestId('splash-progress-stats');
    expect(stats.textContent).toContain('38%');
    expect(stats.textContent).toContain('3.2 MB/s');
    expect(stats.textContent).toContain('24.8 MB');
    expect(stats.textContent).toContain('65.3 MB');
  });

  // #9564: existing cases only supplied integers. Exercise the real component's
  // visible label with Linux fallback telemetry; keep the underlying bar precise.
  it.each(['splash_downloading', 'splash_updating'])(
    '%s: rounds fractional percentage text without changing transfer details',
    (phase) => {
      mocks.splash.downloadProgress = 8.181846572494996;
      mocks.splash.downloadInfo = {
        progress: 8.181846572494996,
        speed: '411.2 KB/s',
        downloaded: '8.5 MB',
        total: '103.5 MB',
      };
      renderSplash(phase);

      const stats = screen.getByTestId('splash-progress-stats');
      expect(stats.textContent).toBe('8%·411.2 KB/s·8.5 MB / 103.5 MB');
      expect(parseFloat(screen.getByTestId('splash-progress-fill').style.width)).toBeCloseTo(
        8.181846572494996,
        4,
      );
    },
  );

  // Regression (2026-11-17): a retry left the bar frozen with stale speed and no reason.
  it.each<[Partial<DownloadProgress>, string]>([
    [
      { phase: 'retrying', retryReason: 'slow', attempt: 2 },
      '42%·downloadProgress.retry.slow·downloadProgress.attempt',
    ],
    [{ phase: 'verifying' }, '42%·downloadProgress.phase.verifying'],
    [
      { phase: 'downloading', speedBps: 1024, etaSeconds: 30 },
      '42%·411.2 KB/s·8.5 MB / 20 MB·downloadProgress.eta',
    ],
  ])('explains the shared download phase on the stats line: %o', (download, label) => {
    mocks.splash.downloadProgress = 42;
    mocks.splash.downloadInfo = {
      progress: 42,
      speed: '411.2 KB/s',
      downloaded: '8.5 MB',
      total: '20 MB',
      download: { ...initialDownloadProgress('downloading', 100), percent: 42, ...download },
    };
    renderSplash('splash_downloading');
    expect(screen.getByTestId('splash-progress-stats').textContent).toBe(label);
  });

  it.each<[number, string]>([
    [0, '0%'],
    [38, '38%'],
    [100, '100%'],
    [-1, '0%'],
    [101, '100%'],
    [Number.NaN, '0%'],
    [Number.POSITIVE_INFINITY, '0%'],
  ])('keeps percentage text finite and bounded for %s', (progress, label) => {
    mocks.splash.downloadProgress = progress;
    renderSplash('splash_downloading');
    expect(screen.getByTestId('splash-progress-stats').textContent).toBe(label);
  });

  // PR #9566: rounding 99.5 must not announce completion before the transfer does.
  it.each(['splash_downloading', 'splash_updating'])(
    '%s: reserves 100 percent for completed progress',
    (phase) => {
      mocks.splash.downloadProgress = 99.5;
      const { rerender } = renderSplash(phase);

      for (const [progress, label] of [
        [99.5, '99%'],
        [99.999, '99%'],
        [100, '100%'],
      ] as const) {
        mocks.splash.downloadProgress = progress;
        rerender(<SplashScreen />);

        expect(screen.getByTestId('splash-progress-stats').textContent).toBe(label);
        expect(parseFloat(screen.getByTestId('splash-progress-fill').style.width)).toBeCloseTo(
          progress,
          4,
        );
      }
    },
  );

  it('update_done:常态去卡片 + 现网 updateDone 文案 + 细长进度条', () => {
    renderSplash('splash_update_done');
    expectBrandWaitingView();
    expect(screen.getByText('splash.tips.updateDone')).toBeTruthy();
    expect(screen.queryByTestId('splash-progress-track')).toBeNull();
  });

  it('checking:常态去卡片 + 现网 checkingEnv 文案 + 细长进度条', () => {
    renderSplash('splash_checking');
    expectBrandWaitingView();
    expect(screen.getByText('splash.tips.checkingEnv')).toBeTruthy();
    expect(screen.queryByTestId('splash-progress-track')).toBeNull();
  });

  it('downloading:紧致卡片 + 现网 waking 文案与 (x/2) 标签 + 进度条', () => {
    mocks.env.step = 1;
    mocks.env.totalSteps = 2;
    mocks.splash.downloadProgress = 12;
    renderSplash('splash_downloading');
    expectDetailCard();
    expect(screen.getByText('splash.tips.waking(1/2)')).toBeTruthy();
    expect(screen.getByTestId('splash-progress-track')).toBeTruthy();
    expect(screen.getByTestId('splash-progress-fill').style.width).toBe('12%');
  });

  it('failed:紧致卡片 + 标题「环境初始化失败」+ 主按钮「重试」→ checkEnvironment', () => {
    renderSplash('splash_failed');
    expectDetailCard();
    expect(screen.queryByTestId('splash-loading-indicator')).toBeNull();
    expect(screen.getByText('splash.envFailed.title')).toBeTruthy();

    const retry = screen.getByTestId('splash-retry-button');
    expect(retry.textContent).toContain('splash.envFailed.retry');
    fireEvent.click(retry);
    expect(mocks.splash.onTipsClick).toHaveBeenCalledTimes(1);
  });

  it('manifest_failed:紧致卡片 + 现网文案 + CTA=重试动作(onRetryManifest)', () => {
    renderSplash('splash_manifest_failed');
    expectDetailCard();
    expect(screen.getByText('splash.manifestFailed.title')).toBeTruthy();
    expect(screen.getByText('splash.manifestFailed.description')).toBeTruthy();
    const cta = screen.getByTestId('splash-manifest-failed-cta');
    expect(cta.textContent).toContain('splash.manifestFailed.confirm');
    fireEvent.click(cta);
    expect(mocks.splash.onRetryManifest).toHaveBeenCalledTimes(1);
    expect(mocks.splash.onSpawnFailedDownload).not.toHaveBeenCalled();
  });

  it('download_failed:紧致卡片 + 现网文案 + CTA=重试动作(onRetryDownload)', () => {
    renderSplash('splash_download_failed');
    expectDetailCard();
    expect(screen.getByText('splash.downloadFailed.title')).toBeTruthy();
    expect(screen.getByText('splash.downloadFailed.description')).toBeTruthy();
    const cta = screen.getByTestId('splash-download-failed-cta');
    expect(cta.textContent).toContain('splash.downloadFailed.confirm');
    fireEvent.click(cta);
    expect(mocks.splash.onRetryDownload).toHaveBeenCalledTimes(1);
    expect(mocks.splash.onSpawnFailedDownload).not.toHaveBeenCalled();
  });

  it('spawn_failed:紧致卡片 + CTA=「前往下载」onSpawnFailedDownload,禁 retry(v6.12/v6.14)', () => {
    renderSplash('splash_spawn_failed');
    expectDetailCard();
    expect(screen.getByText('splash.spawnFailed.title')).toBeTruthy();
    expect(screen.getByText('splash.spawnFailed.description')).toBeTruthy();
    const cta = screen.getByTestId('splash-spawn-failed-cta');
    expect(cta.textContent).toContain('splash.spawnFailed.confirm');
    fireEvent.click(cta);
    // spawn 的 CTA 语义沿现网「前往下载」:只走下载页动作,绝不触发任何 retry
    expect(mocks.splash.onSpawnFailedDownload).toHaveBeenCalledTimes(1);
    expect(mocks.splash.onRetryManifest).not.toHaveBeenCalled();
    expect(mocks.splash.onRetryDownload).not.toHaveBeenCalled();
    expect(mocks.splash.onTipsClick).not.toHaveBeenCalled();
  });

  it('六可见态遍历:常态去卡片,下载/失败态渲染单张紧致卡片且特征互斥', () => {
    const cases: Array<{ phase: string; text: string; bar: boolean; retry: boolean; card: boolean }> = [
      {
        phase: 'splash_checking_update',
        text: 'splash.tips.checkingUpdate',
        bar: false,
        retry: false,
        card: false,
      },
      { phase: 'splash_updating', text: 'splash.tips.updating', bar: true, retry: false, card: true },
      { phase: 'splash_update_done', text: 'splash.tips.updateDone', bar: false, retry: false, card: false },
      { phase: 'splash_checking', text: 'splash.tips.checkingEnv', bar: false, retry: false, card: false },
      { phase: 'splash_downloading', text: 'splash.tips.waking', bar: true, retry: false, card: true },
      { phase: 'splash_failed', text: 'splash.envFailed.title', bar: false, retry: true, card: true },
    ];
    for (const c of cases) {
      const view = renderSplash(c.phase);
      if (c.card) {
        expectDetailCard();
        expect(screen.getAllByTestId('splash-panel').length).toBe(1);
      } else {
        expectBrandWaitingView();
      }
      expect(screen.getByText(c.text, { exact: false })).toBeTruthy();
      expect(!!screen.queryByTestId('splash-progress-track')).toBe(c.bar);
      expect(!!screen.queryByTestId('splash-retry-button')).toBe(c.retry);
      view.unmount();
    }
  });

  it('splash.* / splash.tips.* 现网 key 5 语齐全(含 envFailed 新 key)', () => {
    const localesDir = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../../i18n/locales',
    );
    const required = [
      'tips.checkingUpdate',
      'tips.updating',
      'tips.updateDone',
      'tips.checkingEnv',
      'tips.waking',
      'tips.envFailed',
      'envFailed.title',
      'envFailed.retry',
      'manifestFailed.title',
      'manifestFailed.description',
      'manifestFailed.confirm',
      'downloadFailed.title',
      'downloadFailed.description',
      'downloadFailed.confirm',
      'spawnFailed.title',
      'spawnFailed.description',
      'spawnFailed.confirm',
      'databaseCleanup.title',
      'databaseCleanup.progressLabel',
      'databaseCleanup.phase.preparing',
      'databaseCleanup.phase.backingUp',
      'databaseCleanup.phase.copying',
      'databaseCleanup.phase.cleaning',
      'databaseCleanup.phase.compacting',
      'databaseCleanup.phase.verifying',
      'databaseCleanup.phase.finalizing',
      'databaseCleanup.phase.cancelling',
      'databaseCleanup.elapsedAndRemaining',
      'databaseCleanup.elapsedFinalizing',
      'databaseCleanup.duration.seconds',
      'databaseCleanup.duration.minutes',
      'databaseCleanup.cancelAction',
      'databaseCleanup.cancellingAction',
      'databaseCleanup.finalizingAction',
      'databaseCleanup.cancelHint',
      'databaseCleanup.cancellingHint',
      'databaseCleanup.finalizingHint',
    ];
    for (const locale of ['zh-CN', 'zh-TW', 'en', 'ja', 'ko']) {
      const json = JSON.parse(
        readFileSync(path.join(localesDir, locale, 'common.json'), 'utf8'),
      ) as { splash: Record<string, unknown> };
      for (const key of required) {
        const value = key
          .split('.')
          .reduce<unknown>((acc, part) => (acc as Record<string, unknown>)?.[part], json.splash);
        expect(typeof value, `${locale} splash.${key}`).toBe('string');
        expect((value as string).trim().length, `${locale} splash.${key} 非空`).toBeGreaterThan(0);
      }
    }
    // spawn CTA 语义锚:现网「前往下载」verbatim,禁改重试(v6.14)
    const zhCN = JSON.parse(readFileSync(path.join(localesDir, 'zh-CN', 'common.json'), 'utf8'));
    expect(zhCN.splash.spawnFailed.confirm).toBe('前往下载');
  });

  it('根层透明化:白底全盖由品牌层承载,splash 根不再自带背景,fade 契约保留', () => {
    const { container } = renderSplash('splash_checking');
    const root = container.firstElementChild as HTMLElement;
    expect(root.getAttribute('style') ?? '').not.toContain('background');
    expect(root.getAttribute('style')).toContain('--splash-fade-duration');
    expect(root.className).toContain('opacity-100');
  });

  it('已有会话返回启动用标准较短过渡，首启仍保留 splash 淡出时长', () => {
    mocks.splash.isReturningSession = true;
    const { container } = renderSplash('splash_checking');
    expect((container.firstElementChild as HTMLElement).style.transition).toContain(
      'var(--motion-enter)',
    );
  });

  it('marks the document as splash-active only before fade out', () => {
    const view = renderSplash('splash_checking');
    expect(document.documentElement.getAttribute('data-splash-active')).toBe('1');

    setPhase('fading_out');
    view.rerender(<SplashScreen />);
    expect(document.documentElement.hasAttribute('data-splash-active')).toBe(false);
  });

  it('removes the splash-active marker on unmount', () => {
    const view = renderSplash('splash_checking');
    expect(document.documentElement.getAttribute('data-splash-active')).toBe('1');
    view.unmount();
    expect(document.documentElement.hasAttribute('data-splash-active')).toBe(false);
  });

  it('splash_done / splash_skipped 渲染 null(生命周期跟真实 phase)', () => {
    const view = renderSplash('splash_done');
    expect(view.container.firstElementChild).toBeNull();
    setPhase('splash_skipped');
    view.rerender(<SplashScreen />);
    expect(view.container.firstElementChild).toBeNull();
  });

  it('LocalDbGate 未就绪时 splash_done 仍保持加载视图(登录后不得露白底)', () => {
    mocks.coverHeld = true;
    renderSplash('splash_done');
    expectBrandWaitingView();
    expect(screen.getByText('splash.tips.loadingGalaxy')).toBeTruthy();
    expect(document.documentElement.getAttribute('data-splash-active')).toBe('1');
  });

  it('cover 放行后淡出层不拦截点击', () => {
    mocks.coverHeld = true;
    const view = renderSplash('splash_done');
    mocks.coverHeld = false;
    view.rerender(<SplashScreen />);
    expect(screen.getByTestId('splash-root').className).toContain('pointer-events-none');
    expect(screen.getByTestId('splash-root').className).toContain('opacity-0');
  });

  it('等待 Splash 淡出层完成并可卸载后才上报退场完成', () => {
    vi.useFakeTimers();
    try {
      mocks.coverHeld = true;
      const view = renderSplash('splash_done');
      expect(mocks.handoff.reportSplashExitCompleted).not.toHaveBeenCalled();

      mocks.coverHeld = false;
      view.rerender(<SplashScreen />);
      expect(mocks.handoff.reportSplashExitCompleted).not.toHaveBeenCalled();

      act(() => vi.advanceTimersByTime(499));
      expect(mocks.handoff.reportSplashExitCompleted).not.toHaveBeenCalled();

      act(() => vi.advanceTimersByTime(1));
      expect(mocks.handoff.reportSplashExitCompleted).toHaveBeenCalledTimes(1);
      expect(view.container.firstElementChild).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reduced-motion 下 cover 放行立即卸载,不留 500ms 透明遮罩', () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: String(query).includes('prefers-reduced-motion'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    mocks.coverHeld = true;
    const view = renderSplash('splash_done');
    expectBrandWaitingView();
    mocks.coverHeld = false;
    view.rerender(<SplashScreen />);
    expect(view.container.firstElementChild).toBeNull();
  });

  it('淡出期间开启 reduced-motion 时释放淡出锁并完成卸载', () => {
    vi.useFakeTimers();
    const previousMatchMedia = window.matchMedia;
    let reducedMotion = false;
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    const mediaQuery = {
      get matches() {
        return reducedMotion;
      },
      media: '(prefers-reduced-motion: reduce)',
      addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.add(listener);
      },
      removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.delete(listener);
      },
      addListener: (listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
      removeListener: (listener: (event: MediaQueryListEvent) => void) =>
        listeners.delete(listener),
      dispatchEvent: () => false,
    } as unknown as MediaQueryList;
    window.matchMedia = vi.fn(() => mediaQuery) as unknown as typeof window.matchMedia;

    try {
      mocks.coverHeld = true;
      const view = renderSplash('splash_done');
      mocks.coverHeld = false;
      view.rerender(<SplashScreen />);
      expect(screen.getByTestId('splash-root').className).toContain('opacity-0');
      expect(mocks.handoff.reportSplashExitCompleted).not.toHaveBeenCalled();

      reducedMotion = true;
      act(() => {
        for (const listener of listeners) listener({ matches: true } as MediaQueryListEvent);
      });

      expect(mocks.handoff.reportSplashExitCompleted).toHaveBeenCalledTimes(1);
      expect(view.container.firstElementChild).toBeNull();
    } finally {
      window.matchMedia = previousMatchMedia;
      vi.useRealTimers();
    }
  });

  it('shows startup database cleanup progress, time estimate, and a safe cancel action', async () => {
    const progress: DbSlimmingStartupProgress = {
      requestId: 'request-1',
      phase: 'compacting',
      progress: 72,
      cancellable: true,
      startedAt: Date.now() - 5_000,
      updatedAt: Date.now(),
      estimatedTotalMs: 15_000,
    };
    const api = installDatabaseCleanupApi(progress);
    mocks.coverHeld = true;
    renderSplash('splash_done');

    expect(await screen.findByText('splash.databaseCleanup.title')).toBeTruthy();
    expect(screen.getByText('splash.databaseCleanup.phase.compacting · 72%')).toBeTruthy();
    expect(screen.getByTestId('database-cleanup-progress-fill').style.width).toBe('72%');
    expect(screen.getByTestId('database-cleanup-time').textContent).toBe(
      'splash.databaseCleanup.elapsedAndRemaining',
    );
    expect(screen.queryByTestId('window-controls')).toBeNull();
    fireEvent.click(screen.getByTestId('database-cleanup-cancel'));
    await waitFor(() => expect(api.cancelStartup).toHaveBeenCalledTimes(1));
  });

  it('disables cancellation while the compacted database is being installed', async () => {
    installDatabaseCleanupApi({
      requestId: 'request-1',
      phase: 'finalizing',
      progress: 96,
      cancellable: false,
      startedAt: Date.now() - 5_000,
      updatedAt: Date.now(),
      estimatedTotalMs: 6_000,
    });
    mocks.coverHeld = true;
    renderSplash('splash_done');

    const cancel = await screen.findByTestId('database-cleanup-cancel');
    expect((cancel as HTMLButtonElement).disabled).toBe(true);
    expect(cancel.textContent).toBe('splash.databaseCleanup.finalizingAction');
    expect(screen.getByTestId('database-cleanup-safety-hint').textContent).toBe(
      'splash.databaseCleanup.finalizingHint',
    );
  });

  it('shows startup buddy workspace migration progress and keeps splash mounted until finished', async () => {
    let listener:
      | ((
          next: import('../../../../shared/workspaceMigration').WorkspaceMigrationStartupProgress | null,
        ) => void)
      | null = null;
    const progress: import('../../../../shared/workspaceMigration').WorkspaceMigrationStartupProgress =
      {
        requestId: 'move-1',
        phase: 'copying',
        progress: 48,
        copiedBytes: 24 * 1024 * 1024,
        totalBytes: 50 * 1024 * 1024,
        currentIndex: 1,
        totalCount: 1,
        startedAt: Date.now() - 2_000,
        updatedAt: Date.now(),
      };
    (window as unknown as { electronAPI: unknown }).electronAPI = {
      platform: 'win32',
      localDb: {
        bots: {
          workspaceMigration: {
            getStartupProgress: vi.fn(async () => progress),
            onStartupProgress: vi.fn((cb) => {
              listener = cb;
              return vi.fn();
            }),
          },
        },
      },
    };
    mocks.coverHeld = false;
    const view = renderSplash('splash_done');

    expect(await screen.findByText('splash.workspaceMigration.title')).toBeTruthy();
    expect(screen.getByText('splash.workspaceMigration.phase.copying · 48%')).toBeTruthy();
    expect(screen.getByTestId('workspace-migration-progress-fill').style.width).toBe('48%');
    expect(screen.getByTestId('workspace-migration-bytes').textContent).toBe('24.0 MB / 50.0 MB');
    expect(screen.queryByTestId('window-controls')).toBeNull();

    act(() => {
      listener?.(null);
    });
    await waitFor(() => expect(view.container.firstElementChild).toBeNull());
  });

  // 测试价值：验证启动数据库迁移期间 Splash 展示备份字节与升级步骤，隐藏窗口关闭按钮，
  // 并在迁移完成后清除进度让 Splash 正常卸载（保护大库升级时用户不再面对空白卡顿）。
  it('shows startup database migration backup and upgrade progress, then unmounts when cleared', async () => {
    let listener:
      | ((
          next: import('../../../../shared/localDbMigration').DbMigrationStartupProgress | null,
        ) => void)
      | null = null;
    const backupProgress: import('../../../../shared/localDbMigration').DbMigrationStartupProgress =
      {
        phase: 'backing-up',
        progress: 42,
        copiedBytes: 3 * 1024 * 1024 * 1024,
        totalBytes: 7 * 1024 * 1024 * 1024,
        completedMigrations: 0,
        totalMigrations: 5,
        startedAt: Date.now() - 8_000,
        updatedAt: Date.now(),
      };
    (window as unknown as { electronAPI: unknown }).electronAPI = {
      platform: 'win32',
      localDb: {
        migration: {
          getStartupProgress: vi.fn(async () => backupProgress),
          onStartupProgress: vi.fn((cb) => {
            listener = cb;
            return vi.fn();
          }),
        },
      },
    };
    mocks.coverHeld = false;
    const view = renderSplash('splash_done');

    expect(await screen.findByText('splash.databaseMigration.title')).toBeTruthy();
    expect(screen.getByText('splash.databaseMigration.phase.backingUp · 42%')).toBeTruthy();
    expect(screen.getByTestId('database-migration-progress-fill').style.width).toBe('42%');
    expect(screen.getByTestId('database-migration-stats').textContent).toBe('3.0 GB / 7.0 GB');
    expect(screen.getByTestId('database-migration-safety-hint').textContent).toBe(
      'splash.databaseMigration.safetyHint',
    );
    expect(screen.queryByTestId('window-controls')).toBeNull();

    act(() => {
      listener?.({
        ...backupProgress,
        phase: 'migrating',
        progress: 90,
        copiedBytes: backupProgress.totalBytes,
        completedMigrations: 2,
      });
    });
    expect(screen.getByText('splash.databaseMigration.phase.migrating · 90%')).toBeTruthy();
    expect(screen.getByTestId('database-migration-progress-fill').style.width).toBe('90%');
    expect(screen.getByTestId('database-migration-stats').textContent).toBe(
      'splash.databaseMigration.stepCount',
    );

    act(() => {
      listener?.(null);
    });
    await waitFor(() => expect(view.container.firstElementChild).toBeNull());
  });

  // 测试价值：防止初始化时在途的 getStartupProgress 晚于 onStartupProgress(null) 返回，
  // 将旧进度写回状态并永久卡住 Splash，导致用户无法进入主界面。
  it('ignores a stale getStartupProgress reply after a null push clears database migration', async () => {
    let listener:
      | ((
          next: import('../../../../shared/localDbMigration').DbMigrationStartupProgress | null,
        ) => void)
      | null = null;
    let resolveInitialPoll!: (
      value: import('../../../../shared/localDbMigration').DbMigrationStartupProgress | null,
    ) => void;
    const staleProgress: import('../../../../shared/localDbMigration').DbMigrationStartupProgress =
      {
        phase: 'finalizing',
        progress: 98,
        copiedBytes: 7 * 1024 * 1024 * 1024,
        totalBytes: 7 * 1024 * 1024 * 1024,
        completedMigrations: 5,
        totalMigrations: 5,
        startedAt: Date.now() - 22_000,
        updatedAt: Date.now(),
      };
    (window as unknown as { electronAPI: unknown }).electronAPI = {
      platform: 'win32',
      localDb: {
        migration: {
          getStartupProgress: vi.fn(
            () =>
              new Promise((resolve) => {
                resolveInitialPoll = resolve;
              }),
          ),
          onStartupProgress: vi.fn((cb) => {
            listener = cb;
            return vi.fn();
          }),
        },
      },
    };
    mocks.coverHeld = false;
    const view = renderSplash('splash_done');

    act(() => {
      listener?.(null);
    });
    await act(async () => {
      resolveInitialPoll(staleProgress);
      await Promise.resolve();
    });

    await waitFor(() => expect(view.container.firstElementChild).toBeNull());
    expect(screen.queryByText('splash.databaseMigration.title')).toBeNull();
  });

  // 测试价值：验证小库快速备份+快速升级（<300ms）由渲染进程抑制闪烁，不展示数据库迁移面板。
  it('suppresses migration panel flicker when a small database finishes before the reveal delay', async () => {
    vi.useFakeTimers();
    try {
      let listener:
        | ((
            next: import('../../../../shared/localDbMigration').DbMigrationStartupProgress | null,
          ) => void)
        | null = null;
      const startedAt = Date.now();
      (window as unknown as { electronAPI: unknown }).electronAPI = {
        platform: 'win32',
        localDb: {
          migration: {
            getStartupProgress: vi.fn(async () => null),
            onStartupProgress: vi.fn((cb) => {
              listener = cb;
              return vi.fn();
            }),
          },
        },
      };
      mocks.coverHeld = true;
      renderSplash('splash_done');

      act(() => {
        listener?.({
          phase: 'backing-up',
          progress: 50,
          copiedBytes: 1 * 1024 * 1024,
          totalBytes: 2 * 1024 * 1024,
          completedMigrations: 0,
          totalMigrations: 1,
          startedAt,
          updatedAt: startedAt,
        });
      });
      expect(screen.queryByText('splash.databaseMigration.title')).toBeNull();

      act(() => {
        vi.advanceTimersByTime(100);
        listener?.(null);
      });
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(screen.queryByText('splash.databaseMigration.title')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // 测试价值：验证小库快速备份后主进程被同步 SQL 迁移阻塞（不再推送事件）时，
  // 渲染进程自身 300ms 计时器仍会按时揭示迁移进度面板，且不会因 phase 切换重置计时。
  it('reveals small-database migration progress after 300ms on renderer timer even without further pushes', async () => {
    vi.useFakeTimers();
    try {
      let listener:
        | ((
            next: import('../../../../shared/localDbMigration').DbMigrationStartupProgress | null,
          ) => void)
        | null = null;
      const startedAt = Date.now();
      (window as unknown as { electronAPI: unknown }).electronAPI = {
        platform: 'win32',
        localDb: {
          migration: {
            getStartupProgress: vi.fn(async () => null),
            onStartupProgress: vi.fn((cb) => {
              listener = cb;
              return vi.fn();
            }),
          },
        },
      };
      mocks.coverHeld = false;
      const view = renderSplash('splash_done');

      // Fast backup (<32 MB) transitions quickly to migrating, then Main blocks in synchronous SQL.
      act(() => {
        listener?.({
          phase: 'backing-up',
          progress: 20,
          copiedBytes: 512 * 1024,
          totalBytes: 2 * 1024 * 1024,
          completedMigrations: 0,
          totalMigrations: 2,
          startedAt,
          updatedAt: startedAt,
        });
      });
      act(() => {
        vi.advanceTimersByTime(50);
        listener?.({
          phase: 'migrating',
          progress: 86,
          copiedBytes: 2 * 1024 * 1024,
          totalBytes: 2 * 1024 * 1024,
          completedMigrations: 0,
          totalMigrations: 2,
          startedAt,
          updatedAt: startedAt + 50,
        });
      });
      expect(screen.queryByText('splash.databaseMigration.title')).toBeNull();

      // 249ms later (299ms total) still hidden; at 300ms total it reveals with zero new pushes.
      act(() => {
        vi.advanceTimersByTime(249);
      });
      expect(screen.queryByText('splash.databaseMigration.title')).toBeNull();

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(screen.getByText('splash.databaseMigration.title')).toBeTruthy();
      expect(screen.getByText('splash.databaseMigration.phase.migrating · 86%')).toBeTruthy();
      expect(screen.getByTestId('database-migration-progress-fill').style.width).toBe('86%');

      act(() => {
        listener?.(null);
      });
      expect(view.container.firstElementChild).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
