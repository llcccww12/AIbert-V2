/**
 * `maker:agent:binary-version` — About 页的本地版本与线上更新判断。
 *
 * 普通调用不能等网络（离线时关于页要立刻显示本地版本）；checkLatest 只在线上
 * 版本严格更高时报告可更新，与启动安装「保留不旧于 manifest 的本地版本」同口径。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  fetchManifest: vi.fn(),
  execFile: vi.fn(),
  versions: new Map<string, string>(),
  trust: vi.fn(),
  isDeviceLink: vi.fn(() => false),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      h.handlers.set(channel, handler);
    }),
  },
}));
vi.mock('node:child_process', () => ({ execFile: h.execFile }));
vi.mock('../../logger.js', () => ({
  createLogger: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../pi-kernel.js', () => ({ registerPiKernelIpc: vi.fn() }));
vi.mock('../../security/trustedAppRenderer.js', () => ({
  assertTrustedAppRendererEvent: (event: unknown) => h.trust(event),
}));
vi.mock('../../device-link/invoke-context.js', () => ({
  isDeviceLinkInvoke: () => h.isDeviceLink(),
}));
vi.mock('../../manifestService.js', () => ({
  fetchManifest: h.fetchManifest,
  getPlatformKey: () => 'darwin-arm64',
}));
vi.mock('../../agent-binaries/index.js', () => ({
  getReadyBinaryPath: (kind: string) => `/managed/${kind}`,
  getCachedBinaryStatus: () => ({ binaryReady: false, binaryPath: null }),
  isVettedAgentBinaryPath: () => true,
}));

const { registerMakerBinaryVersionIpc } = await import('../binary-version.js');
const { MAKER_INVOKE } = await import('../channels.js');

function installable(version: string, file = `runtime/${version}/pkg`) {
  return { version, file, sha256: 'a'.repeat(64), size: 7 };
}

function invoke(kind: unknown, options?: unknown) {
  const handler = h.handlers.get(MAKER_INVOKE.AGENT_BINARY_VERSION);
  if (!handler) throw new Error('handler not registered');
  return handler({}, kind, options) as Promise<{
    version: string | null;
    latestVersion: string | null;
    updateAvailable: boolean;
    latestCheckFailed: boolean;
  }>;
}

describe('maker:agent:binary-version', () => {
  // Unit regression: the IPC previously spawned Codex outside the startup probe's
  // environment boundary. Check the actual handler's child env and cleanup.
  it('isolates the About version query from the user Codex home', async () => {
    let home = '';
    h.fetchManifest.mockResolvedValue(null);
    h.execFile.mockImplementation((_file, _args, options, callback) => {
      home = options.env?.CODEX_HOME;
      expect(home).toBeTruthy();
      expect(existsSync(home)).toBe(true);
      callback(null, 'codex-cli 0.145.0', '');
    });
    await expect(invoke('codex', { checkLatest: true })).resolves.toMatchObject({ version: 'codex-cli 0.145.0' });
    expect(home).toBeTruthy();
    expect(existsSync(home)).toBe(false);
  });

  beforeEach(() => {
    h.handlers.clear();
    h.fetchManifest.mockReset();
    h.versions.clear();
    h.trust.mockReset().mockImplementation(() => {});
    h.isDeviceLink.mockReset().mockReturnValue(false);
    h.execFile.mockReset().mockImplementation((
      binaryPath: string,
      _args: string[],
      _options: unknown,
      callback: (error: Error | null, stdout: string, stderr: string) => void,
    ) => {
      callback(null, h.versions.get(binaryPath) ?? '', '');
    });
    registerMakerBinaryVersionIpc();
  });


  it('rejects an untrusted renderer before probing or fetching the manifest', async () => {
    h.trust.mockImplementation(() => {
      throw new Error('PERMISSION_DENIED');
    });
    h.versions.set('/managed/codex', 'codex-cli 0.145.0');
    h.fetchManifest.mockReturnValue(new Promise(() => {}));

    await expect(invoke('codex', { checkLatest: true })).rejects.toThrow('PERMISSION_DENIED');
    expect(h.execFile).not.toHaveBeenCalled();
    expect(h.fetchManifest).not.toHaveBeenCalled();
  });

  it('still serves a device-link invoke that has no renderer sender', async () => {
    h.isDeviceLink.mockReturnValue(true);
    h.trust.mockImplementation(() => {
      throw new Error('PERMISSION_DENIED');
    });
    h.versions.set('/managed/codex', 'codex-cli 0.145.0');

    await expect(invoke('codex')).resolves.toMatchObject({ version: 'codex-cli 0.145.0' });
    expect(h.trust).not.toHaveBeenCalled();
  });

  // Unit / clean-profile regression: use a local PATH fixture while the managed
  // copy remains separate. Reject relative entries, and never return a host path
  // or consult the managed update channel for this probe.
  it('reads the system CLI version past relative entries and the managed Codex launcher', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'aibert-about-cli-'));
    const other = path.join(root, 'other');
    const managed = path.join(root, 'codex-package', '0.166.0', 'codex-path');
    const command = process.platform === 'win32' ? 'codex.exe' : 'codex';
    const executable = path.join(root, command);
    const relative = path.relative(process.cwd(), other);
    try {
      await mkdir(other);
      await mkdir(managed, { recursive: true });
      await writeFile(path.join(other, command), '', { mode: 0o755 });
      await writeFile(path.join(managed, command), '', { mode: 0o755 });
      await writeFile(executable, '', { mode: 0o755 });
      vi.stubEnv('PATH', [relative, managed, root].join(path.delimiter));
      h.versions.set(executable, 'codex-cli 0.143.0');

      await expect(invoke('codex', { systemOnly: true })).resolves.toMatchObject({
        version: '0.143.0',
        binaryPath: null,
        latestVersion: null,
        updateAvailable: false,
      });
      expect(h.execFile).toHaveBeenCalledExactlyOnceWith(
        executable, ['--version'], expect.any(Object), expect.any(Function),
      );
      expect(h.fetchManifest).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { force: true, recursive: true });
    }
  });

  // Unit / trusted-renderer boundary: device-link can still read the managed
  // version, but opting into host PATH discovery must stop before any probe.
  it('denies system CLI probing through device-link', async () => {
    h.isDeviceLink.mockReturnValue(true);
    await expect(invoke('codex', { systemOnly: true })).rejects.toThrow('PERMISSION_DENIED');
    expect(h.execFile).not.toHaveBeenCalled();
    expect(h.fetchManifest).not.toHaveBeenCalled();
  });

  // About's real version IPC with a Finder-style PATH. A version-manager
  // install can have both codex and its node interpreter outside that PATH.
  it.runIf(process.platform === 'darwin')('finds the Codex installed in the default NVM node directory from About', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'aibert-about-nvm-'));
    const bin = path.join(root, 'versions', 'node', 'v22.23.3', 'bin');
    const executable = path.join(bin, 'codex');
    try {
      await mkdir(bin, { recursive: true });
      await mkdir(path.join(root, 'alias'));
      await writeFile(path.join(root, 'alias', 'default'), '22\n');
      await writeFile(executable, '', { mode: 0o755 });
      vi.stubEnv('PATH', '/usr/bin:/bin');
      vi.stubEnv('NVM_DIR', root);
      h.versions.set(executable, 'codex-cli 0.166.0');
      await expect(invoke('codex', { systemOnly: true })).resolves.toMatchObject({
        version: '0.166.0', binaryPath: null,
      });
      expect(h.execFile).toHaveBeenCalledWith(executable, ['--version'],
        expect.objectContaining({ env: expect.objectContaining({ PATH: bin + ':/usr/bin:/bin' }) }), expect.any(Function));
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { force: true, recursive: true });
    }
  });

  it('returns the local version without touching the network', async () => {
    h.versions.set('/managed/claude-code', '2.1.258 (Claude Code)');
    h.fetchManifest.mockReturnValue(new Promise(() => {}));

    await expect(invoke('claude-code')).resolves.toMatchObject({
      version: '2.1.258 (Claude Code)',
      latestVersion: null,
      updateAvailable: false,
      latestCheckFailed: false,
    });
    expect(h.fetchManifest).not.toHaveBeenCalled();
  });

  it('reports an update only when the channel version is strictly newer', async () => {
    h.versions.set('/managed/codex', 'codex-cli 0.145.0');
    h.fetchManifest.mockResolvedValue({ codexPackage: installable('0.146.0') });
    await expect(invoke('codex', { checkLatest: true })).resolves.toMatchObject({
      latestVersion: '0.146.0',
      updateAvailable: true,
      latestCheckFailed: false,
    });
  });

  it('does not offer an update from a legacy codex manifest field the installer cannot consume', async () => {
    h.versions.set('/managed/codex', 'codex-cli 0.145.0');
    h.fetchManifest.mockResolvedValue({ codex: { version: '0.146.0' } });
    // The manifest was read; a missing installable asset is "no update", not a failed check.
    await expect(invoke('codex', { checkLatest: true })).resolves.toMatchObject({
      latestVersion: null,
      updateAvailable: false,
      latestCheckFailed: false,
    });
  });

  it.each(['0.145.0', '0.144.9'])('does not offer a no-op update when the channel has %s', async (latest) => {
    h.versions.set('/managed/codex', 'codex-cli 0.145.0');
    h.fetchManifest.mockResolvedValue({ codexPackage: installable(latest) });
    await expect(invoke('codex', { checkLatest: true })).resolves.toMatchObject({
      latestVersion: latest,
      updateAvailable: false,
    });
  });

  it('never offers the About update for Pi, which has its own kernel manager', async () => {
    h.versions.set('/managed/pi', 'pi 0.84.4');
    h.fetchManifest.mockResolvedValue({ pi: installable('0.90.0') });
    await expect(invoke('pi', { checkLatest: true })).resolves.toMatchObject({ updateAvailable: false });
  });

  it('keeps the local version and reports a failed check when the manifest is unreachable', async () => {
    h.versions.set('/managed/claude-code', '2.1.258 (Claude Code)');
    h.fetchManifest.mockRejectedValue(new Error('offline'));
    await expect(invoke('claude-code', { checkLatest: true })).resolves.toMatchObject({
      version: '2.1.258 (Claude Code)',
      latestVersion: null,
      updateAvailable: false,
      latestCheckFailed: true,
    });
  });

  it('reports a failed check when fetchManifest resolves without a manifest', async () => {
    h.versions.set('/managed/codex', 'codex-cli 0.145.0');
    h.fetchManifest.mockResolvedValue(null);
    await expect(invoke('codex', { checkLatest: true })).resolves.toMatchObject({
      version: 'codex-cli 0.145.0',
      latestVersion: null,
      updateAvailable: false,
      latestCheckFailed: true,
    });
  });


  it('re-probes on checkLatest instead of comparing a cached --version', async () => {
    h.versions.set('/managed/codex', 'codex-cli 0.145.0');
    h.fetchManifest.mockResolvedValue({ codexPackage: installable('0.146.0') });
    await expect(invoke('codex', { checkLatest: true })).resolves.toMatchObject({
      version: 'codex-cli 0.145.0',
      updateAvailable: true,
    });

    h.versions.set('/managed/codex', 'codex-cli 0.146.0');
    await expect(invoke('codex')).resolves.toMatchObject({ version: 'codex-cli 0.145.0' });
    await expect(invoke('codex', { checkLatest: true })).resolves.toMatchObject({
      version: 'codex-cli 0.146.0',
      latestVersion: '0.146.0',
      updateAvailable: false,
    });
  });

  it('does not advertise an update the installer would reject', async () => {
    h.versions.set('/managed/codex', 'codex-cli 0.145.0');
    h.fetchManifest.mockResolvedValue({
      codexPackage: { version: '0.146.0', file: 'runtime/0.146.0/pkg' },
    });
    await expect(invoke('codex', { checkLatest: true })).resolves.toMatchObject({
      latestVersion: null,
      updateAvailable: false,
    });

    h.fetchManifest.mockResolvedValue({
      codexPackage: installable('0.146.0', 'codex/win32-x64/0.146.0/pkg'),
    });
    await expect(invoke('codex', { checkLatest: true })).resolves.toMatchObject({
      latestVersion: null,
      updateAvailable: false,
    });
  });


  it('does not advertise an update whose sha256 the downloader would reject', async () => {
    h.versions.set('/managed/codex', 'codex-cli 0.145.0');
    for (const sha256 of ['', 'not-hex', 'abcd', 'g'.repeat(64), 'a'.repeat(63), 'a'.repeat(65)]) {
      const asset = installable('0.146.0');
      asset.sha256 = sha256;
      h.fetchManifest.mockResolvedValue({ codexPackage: asset });
      await expect(invoke('codex', { checkLatest: true })).resolves.toMatchObject({
        latestVersion: null,
        updateAvailable: false,
      });
    }
  });


  it('does not advertise an update whose size the downloader would reject', async () => {
    h.versions.set('/managed/codex', 'codex-cli 0.145.0');
    for (const size of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const asset = installable('0.146.0');
      asset.size = size;
      h.fetchManifest.mockResolvedValue({ codexPackage: asset });
      await expect(invoke('codex', { checkLatest: true })).resolves.toMatchObject({
        latestVersion: null,
        updateAvailable: false,
      });
    }
  });

  it('rejects malformed options', async () => {
    await expect(invoke('codex', { checkLatest: 'yes' })).rejects.toThrow();
    await expect(invoke('codex', 'checkLatest')).rejects.toThrow();
  });
});
