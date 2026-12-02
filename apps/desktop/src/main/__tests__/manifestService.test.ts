import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TEST_CDN_BASE_URL } from '../../test/vitest/clientEndpointsFixture';

const originalPlatform = process.platform;
const originalArch = process.arch;
const netRequest = vi.hoisted(() => vi.fn());
const canaryRead = vi.hoisted(() => vi.fn(() => false));
const isBetaChannelEnabled = vi.hoisted(() => vi.fn(() => false));
const getClientEndpoint = vi.hoisted(() => vi.fn(() => TEST_CDN_BASE_URL));
const aibertIdentity = vi.hoisted(() => vi.fn(() => false));

vi.mock('@aibert/maker-shared/brand-identity', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aibert/maker-shared/brand-identity')>();
  return { ...actual, get BRAND_IDENTITY() {
    return aibertIdentity() ? actual.AIBERT_BRAND_IDENTITY : actual.BRAND_IDENTITY;
  } };
});

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getPath: vi.fn(() => '/tmp'),
  },
  net: { request: netRequest },
}));

vi.mock('../canaryFlagStore', () => ({
  read: canaryRead,
}));

vi.mock('../updateChannelStore', () => ({
  isBetaChannelEnabled,
}));

vi.mock('../clientEndpointsService', () => ({
  getClientEndpoint,
}));

const runningTranslated = vi.hoisted(() => vi.fn(() => false));
vi.mock('../arm64Translation', () => ({
  isRunningUnderArm64Translation: runningTranslated,
}));

vi.mock('../logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

function mockManifestResponse(body: string, onEnd?: () => void): void {
  const request = new EventEmitter() as EventEmitter & {
    abort: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
  };
  request.abort = vi.fn();
  request.end = vi.fn(() => {
    const response = new EventEmitter() as EventEmitter & { statusCode: number };
    response.statusCode = 200;
    request.emit('response', response);
    response.emit('data', Buffer.from(body));
    onEnd?.();
    response.emit('end');
  });
  netRequest.mockReturnValueOnce(request);
}

const RELEASE_MANIFEST = JSON.stringify({
  app: { version: '0.0.65' },
});

const LINUX_BETA_MANIFEST = {
  app: {
    version: '0.0.66',
    installer: {
      file: 'app/linux-x64/cindy-0.0.66-amd64.deb',
      sha256: 'a'.repeat(64),
      size: 123,
    },
  },
};

function setRuntime(platform: NodeJS.Platform, arch: string): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  Object.defineProperty(process, 'arch', { value: arch, configurable: true });
}

describe('manifestService cache channel identity', () => {
  beforeEach(() => {
    netRequest.mockReset();
    canaryRead.mockReset();
    canaryRead.mockReturnValue(false);
    isBetaChannelEnabled.mockReset();
    isBetaChannelEnabled.mockReturnValue(false);
    getClientEndpoint.mockReset();
    getClientEndpoint.mockReturnValue(TEST_CDN_BASE_URL);
  });

  afterEach(async () => {
    const { clearCachedManifest } = await import('../manifestService');
    clearCachedManifest();
  });

  // Optional binary preparation observes metadata; it cannot change the result
  // of the application's update lookup, even if the observer fails. Tier: unit.
  it('isolates optional metadata observers and honors unsubscribe', async () => {
    const service = await import('../manifestService');
    const observer = vi.fn(() => { throw new Error('optional prefetch failed'); });
    const unsubscribe = service.onManifestFetched(observer);
    try {
      mockManifestResponse(RELEASE_MANIFEST);
      await expect(service.fetchManifest()).resolves.toMatchObject({ app: { version: '0.0.65' } });
      expect(observer).toHaveBeenCalledOnce();
      unsubscribe();
      mockManifestResponse(RELEASE_MANIFEST);
      await expect(service.fetchManifest()).resolves.toMatchObject({ app: { version: '0.0.65' } });
      expect(observer).toHaveBeenCalledOnce();
    } finally { unsubscribe(); }
  });

  it('discards a cached release manifest after the shared channel switches to beta', async () => {
    mockManifestResponse(RELEASE_MANIFEST);
    const service = await import('../manifestService');

    await expect(service.fetchManifest()).resolves.toMatchObject({ app: { version: '0.0.65' } });
    expect(service.getCachedManifest()).toMatchObject({ app: { version: '0.0.65' } });

    isBetaChannelEnabled.mockReturnValue(true);

    expect(service.getCachedManifest()).toBeNull();
    expect(netRequest.mock.calls[0]?.[0]).toContain('manifest-');
    expect(String(netRequest.mock.calls[0]?.[0])).not.toContain('-beta.json');
  });

  it('aborts an unread non-200 response before removing cancellation ownership', async () => {
    const request = Object.assign(new EventEmitter(), { end: vi.fn(), abort: vi.fn() });
    const response = Object.assign(new EventEmitter(), { statusCode: 404 });
    netRequest.mockReturnValueOnce(request);
    const controller = new AbortController();
    const service = await import('../manifestService');
    const pending = service.fetchManifest(1_000, controller.signal);
    request.emit('response', response);
    await expect(pending).resolves.toBeNull();
    expect(request.abort).toHaveBeenCalledTimes(1);
    controller.abort();
    expect(request.abort).toHaveBeenCalledTimes(1);
  });

  it('does not cache a fetch that finishes after the shared channel changes', async () => {
    mockManifestResponse(RELEASE_MANIFEST, () => {
      isBetaChannelEnabled.mockReturnValue(true);
    });
    const service = await import('../manifestService');

    await expect(service.fetchManifest()).resolves.toBeNull();
    expect(service.getCachedManifest()).toBeNull();
  });
});

describe('AIbert application update source', () => {
  beforeEach(() => {
    setRuntime('win32', 'x64');
    aibertIdentity.mockReturnValue(true);
    canaryRead.mockReturnValue(false);
    isBetaChannelEnabled.mockReturnValue(false);
    getClientEndpoint.mockReturnValue(TEST_CDN_BASE_URL);
    netRequest.mockReset();
  });

  afterEach(async () => {
    aibertIdentity.mockReturnValue(false);
    setRuntime(originalPlatform, originalArch);
    vi.unstubAllGlobals();
    (await import('../manifestService')).clearCachedManifest();
  });

  // Unit regression for the app update entry point: a packaged branded client
  // used to request Cindy's app manifest whenever the configured base was blank.
  it.each(['', TEST_CDN_BASE_URL, new URL(TEST_CDN_BASE_URL).origin, 'https://hotfix.cindy.app/cindy'])('does not look up application updates with base %j', async (base) => {
    vi.stubGlobal('__AIBERT_APP_UPDATE_BASE_URL__', base);
    const service = await import('../manifestService');
    await expect(service.fetchAppUpdateManifest()).resolves.toBeNull();
    expect(netRequest).not.toHaveBeenCalled();
  });

  it('checks the dedicated feed without replacing the engine manifest', async () => {
    const base = 'http://127.0.0.1:15183/api/public/v1/desktop-releases';
    vi.stubGlobal('__AIBERT_APP_UPDATE_BASE_URL__', base);
    vi.stubGlobal('__AIBERT_DESKTOP_ISOLATED_RELEASE__', true);
    const service = await import('../manifestService');
    const engines = { codexPackage: {
      version: '0.166.0', file: 'win32-x64/codex.tar.gz', sha256: 'a'.repeat(64), size: 123,
    } };
    mockManifestResponse(JSON.stringify(engines));
    await expect(service.fetchManifest()).resolves.toEqual(engines);
    expect(netRequest).toHaveBeenLastCalledWith({
      url: expect.stringContaining(`${base}/runtimes/manifest-win32-x64.json?t=`),
      redirect: 'error',
    });
    mockManifestResponse(JSON.stringify({ app: { version: '9.0.1' } }));

    await expect(service.fetchAppUpdateManifest()).resolves.toMatchObject({ app: { version: '9.0.1' } });
    expect(netRequest).toHaveBeenLastCalledWith({
      url: expect.stringContaining(`${base}/manifest-win32-x64.json?t=`),
      redirect: 'error',
    });
    expect(service.getCachedManifest()).toEqual(engines);
  });

  it('only enables the isolated runtime feed and rejects a path outside it', async () => {
    vi.stubGlobal('__AIBERT_APP_UPDATE_BASE_URL__', 'https://updates.aibert.test/releases/');
    const service = await import('../manifestService');
    await expect(service.fetchManifest()).resolves.toBeNull();
    expect(netRequest).not.toHaveBeenCalled();

    vi.stubGlobal('__AIBERT_DESKTOP_ISOLATED_RELEASE__', true);
    vi.stubGlobal('__AIBERT_APP_UPDATE_BASE_URL__', 'http://127.0.0.1:15183/releases');
    mockManifestResponse(JSON.stringify({ pi: { version: '1.5.2', file: '../pi.tar.gz', sha256: 'a'.repeat(64), size: 123 } }));
    await expect(service.fetchManifest()).resolves.toBeNull();
    expect(service.getCachedManifest()).toBeNull();
  });

  // The only reason to permit HTTP in a versioned AIbert package is a
  // deliberately isolated local macOS install test, including a package whose
  // private-server sign-in leaves the legacy CDN unset. Tier: unit.
  it.each([TEST_CDN_BASE_URL, ''])('accepts the local macOS feed only for an isolated release test with legacy CDN %j', async (cdnBase) => {
    setRuntime('darwin', 'arm64');
    getClientEndpoint.mockReturnValue(cdnBase);
    const base = 'http://127.0.0.1:15183/api/public/v1/desktop-releases';
    vi.stubGlobal('__AIBERT_APP_UPDATE_BASE_URL__', base);
    const service = await import('../manifestService');
    await expect(service.fetchAppUpdateManifest()).resolves.toBeNull();
    expect(netRequest).not.toHaveBeenCalled();

    vi.stubGlobal('__AIBERT_DESKTOP_ISOLATED_RELEASE__', true);
    vi.stubGlobal('__AIBERT_APP_UPDATE_BASE_URL__', 'http://updates.example.test/releases');
    await expect(service.fetchAppUpdateManifest()).resolves.toBeNull();
    expect(netRequest).not.toHaveBeenCalled();

    vi.stubGlobal('__AIBERT_APP_UPDATE_BASE_URL__', base);
    mockManifestResponse(RELEASE_MANIFEST);
    await expect(service.fetchAppUpdateManifest()).resolves.toMatchObject({ app: { version: '0.0.65' } });
    expect(netRequest).toHaveBeenCalledWith({
      url: expect.stringContaining(`${base}/manifest-darwin-arm64.json?t=`),
      redirect: 'error',
    });
    expect(service.getCachedManifest()).toBeNull();
  });

  it('uses the same dedicated HTTPS feed for both Mac architectures under Rosetta', async () => {
    setRuntime('darwin', 'x64');
    runningTranslated.mockReturnValue(true);
    vi.stubGlobal('__AIBERT_APP_UPDATE_BASE_URL__', 'https://updates.aibert.test/releases');
    const release = (arch: string) => JSON.stringify({ app: { version: '0.1.2', hotfix: {
      file: `aibert-0.1.2-${arch}-hotfix.zip`, sha256: 'a'.repeat(64), size: 123,
    } } });
    try {
      mockManifestResponse(release('x64'));
      mockManifestResponse(release('arm64'));
      const service = await import('../manifestService');
      const manifest = await service.fetchAppUpdateManifest();
      expect(manifest?.app.hotfix?.file).toBe('aibert-0.1.2-arm64-hotfix.zip');
      expect(service.getCachedManifest()).toBeNull();
      expect(netRequest).toHaveBeenCalledTimes(2);
      expect(netRequest).toHaveBeenLastCalledWith({
        url: expect.stringContaining('https://updates.aibert.test/releases/manifest-darwin-arm64.json?t='),
        redirect: 'error',
      });
    } finally {
      runningTranslated.mockReturnValue(false);
    }
  });
});

describe('probeBetaManifest', () => {
  beforeEach(() => {
    netRequest.mockReset();
    canaryRead.mockReset();
    canaryRead.mockReturnValue(false);
    isBetaChannelEnabled.mockReset();
    isBetaChannelEnabled.mockReturnValue(false);
    getClientEndpoint.mockReset();
    getClientEndpoint.mockReturnValue(TEST_CDN_BASE_URL);
  });

  afterEach(async () => {
    setRuntime(originalPlatform, originalArch);
    const { clearCachedManifest } = await import('../manifestService');
    clearCachedManifest();
  });

  it('rejects an HTTP 200 body that is not a usable beta manifest', async () => {
    setRuntime('win32', 'x64');
    mockManifestResponse('<html>error</html>');
    const service = await import('../manifestService');
    await expect(service.probeBetaManifest()).resolves.toBe(false);
  });

  it('keeps accepting a parseable beta manifest outside Linux', async () => {
    setRuntime('win32', 'x64');
    mockManifestResponse(RELEASE_MANIFEST);
    const service = await import('../manifestService');
    await expect(service.probeBetaManifest()).resolves.toBe(true);
  });

  it('rejects a beta manifest whose app version is not valid SemVer', async () => {
    setRuntime('linux', 'x64');
    mockManifestResponse(
      JSON.stringify({
        ...LINUX_BETA_MANIFEST,
        app: { ...LINUX_BETA_MANIFEST.app, version: 'not-semver' },
      }),
    );
    const service = await import('../manifestService');

    await expect(service.probeBetaManifest()).resolves.toBe(false);
  });

  // Regression: ARM64 beta builds must reach the same real manifest probe and
  // .deb validation as x64, rather than failing before the request. Tier: unit.
  it.each(['x64', 'arm64'])('accepts a Linux %s beta manifest with a complete .deb installer', async (arch) => {
    setRuntime('linux', arch);
    mockManifestResponse(JSON.stringify({
      ...LINUX_BETA_MANIFEST,
      app: {
        ...LINUX_BETA_MANIFEST.app,
        installer: {
          ...LINUX_BETA_MANIFEST.app.installer,
          file: `app/linux-${arch}/cindy-0.0.66-${arch === 'x64' ? 'amd64' : 'arm64'}.deb`,
        },
      },
    }));
    const service = await import('../manifestService');

    await expect(service.probeBetaManifest()).resolves.toBe(true);
    expect(String(netRequest.mock.calls[0]?.[0])).toContain(`manifest-linux-${arch}-beta.json`);
  });

  it.each([
    ['a missing installer', { app: { version: '0.0.66' } }],
    [
      'a non-deb installer',
      {
        app: {
          ...LINUX_BETA_MANIFEST.app,
          installer: { ...LINUX_BETA_MANIFEST.app.installer, file: 'cindy.rpm' },
        },
      },
    ],
    [
      'a malformed SHA-256',
      {
        app: {
          ...LINUX_BETA_MANIFEST.app,
          installer: { ...LINUX_BETA_MANIFEST.app.installer, sha256: 'abc' },
        },
      },
    ],
    [
      'a zero installer size',
      {
        app: {
          ...LINUX_BETA_MANIFEST.app,
          installer: { ...LINUX_BETA_MANIFEST.app.installer, size: 0 },
        },
      },
    ],
    [
      'a non-numeric installer size',
      {
        app: {
          ...LINUX_BETA_MANIFEST.app,
          installer: { ...LINUX_BETA_MANIFEST.app.installer, size: '123' },
        },
      },
    ],
  ].flatMap(([reason, manifest]) => ['x64', 'arm64'].map((arch) => ({ arch, reason, manifest }))))(
    'rejects a Linux $arch beta manifest with $reason',
    async ({ arch, manifest }) => {
      setRuntime('linux', arch);
      mockManifestResponse(JSON.stringify(manifest));
      const service = await import('../manifestService');

      await expect(service.probeBetaManifest()).resolves.toBe(false);
      expect(netRequest).toHaveBeenCalledOnce();
    },
  );

  it('does not probe the beta channel on unsupported Linux architectures', async () => {
    setRuntime('linux', 'ia32');
    const service = await import('../manifestService');

    await expect(service.probeBetaManifest()).resolves.toBe(false);
    expect(netRequest).not.toHaveBeenCalled();
  });
});

// NZWG-9FC9：Apple 芯片上的 darwin-x64 包按 process.arch 只能拿到 x64 清单，永远留在
// Rosetta 转译里。应用更新改看 arm64 清单，但 x64 缓存要留给按进程架构安装的引擎。
describe('fetchAppUpdateManifest', () => {
  const X64 = { app: { version: '0.1.128', hotfix: { file: 'hotfix/darwin-x64/x64.zip', sha256: 'a'.repeat(64) } } };
  const ARM = { app: { version: '0.1.128', hotfix: { file: 'hotfix/darwin-arm64/arm.zip', sha256: 'b'.repeat(64) } } };

  function mockNotFound(): void {
    const request = Object.assign(new EventEmitter(), {
      abort: vi.fn(),
      end: vi.fn(() => request.emit('response', Object.assign(new EventEmitter(), { statusCode: 404 }))),
    });
    netRequest.mockReturnValueOnce(request);
  }

  beforeEach(() => {
    netRequest.mockReset();
    runningTranslated.mockReturnValue(true);
    setRuntime('darwin', 'x64');
  });

  afterEach(async () => {
    setRuntime(originalPlatform, originalArch);
    runningTranslated.mockReturnValue(false);
    isBetaChannelEnabled.mockReturnValue(false);
    (await import('../manifestService')).clearCachedManifest();
  });

  it('uses the arm64 manifest for app updates without replacing the x64 engine cache', async () => {
    mockManifestResponse(JSON.stringify(X64));
    mockManifestResponse(JSON.stringify(ARM));
    const service = await import('../manifestService');

    const manifest = await service.fetchAppUpdateManifest();

    expect(manifest?.app.hotfix?.file).toBe('hotfix/darwin-arm64/arm.zip');
    expect(service.getAppUpdateTargetArch(manifest!)).toBe('arm64');
    expect(service.getCachedManifest()?.app.hotfix?.file).toBe('hotfix/darwin-x64/x64.zip');
    expect(netRequest.mock.calls.map(([url]) => String(url).match(/manifest-[\w-]+\.json/)?.[0]))
      .toEqual(['manifest-darwin-x64.json', 'manifest-darwin-arm64.json']);
  });

  it('keeps the x64 update when the arm64 manifest is missing or behind', async () => {
    const service = await import('../manifestService');

    mockManifestResponse(JSON.stringify(X64));
    mockNotFound();
    const missing = await service.fetchAppUpdateManifest();
    expect(missing?.app.hotfix?.file).toBe('hotfix/darwin-x64/x64.zip');
    expect(service.getAppUpdateTargetArch(missing!)).toBeUndefined();

    mockManifestResponse(JSON.stringify({ app: { ...X64.app, version: '0.1.129' } }));
    mockManifestResponse(JSON.stringify(ARM));
    const behind = await service.fetchAppUpdateManifest();
    expect(behind?.app.version).toBe('0.1.129');
    expect(service.getAppUpdateTargetArch(behind!)).toBeUndefined();

    // 200 但不可安装（没有 hotfix、版本非法）的 arm64 清单不能挡住 x64 更新。
    for (const unusable of [{ app: { version: '0.1.130' } }, { app: { ...ARM.app, version: 'not-semver' } }]) {
      mockManifestResponse(JSON.stringify(X64));
      mockManifestResponse(JSON.stringify(unusable));
      const kept = await service.fetchAppUpdateManifest();
      expect(kept?.app.hotfix?.file).toBe('hotfix/darwin-x64/x64.zip');
      expect(service.getAppUpdateTargetArch(kept!)).toBeUndefined();
    }
  });

  it('discards both responses when the channel changes between the two reads', async () => {
    mockManifestResponse(JSON.stringify(X64));
    mockManifestResponse(JSON.stringify(ARM), () => {
      isBetaChannelEnabled.mockReturnValue(true);
    });
    const service = await import('../manifestService');

    await expect(service.fetchAppUpdateManifest()).resolves.toBeNull();
  });

  it('does not request another manifest for native builds', async () => {
    runningTranslated.mockReturnValue(false);
    mockManifestResponse(JSON.stringify(X64));
    const service = await import('../manifestService');

    const manifest = await service.fetchAppUpdateManifest();

    expect(service.getAppUpdateTargetArch(manifest!)).toBeUndefined();
    expect(netRequest).toHaveBeenCalledOnce();
  });
});
