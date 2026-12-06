/**
 * factory.ts tar-gz-dir(整目录分发,pi 形态)回归。
 *
 * 覆盖:
 *  - CDN 约定布局(归档根即完整 dist):解压后主执行文件 + 旁侧资产就位,
 *    写 .verified,归档中间文件被清理;
 *  - 上游 Unix 包嵌套布局(dist 包在与主执行文件同名的目录里):容错上移;
 *  - 归档缺主执行文件:prepare 失败,不写 .verified;
 *  - optionalAsset:manifest 缺字段时 peekNeedsDownload 返回 false(可选资产
 *    不计入 splash 下载步数),非 optional 保持保守 true。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { create as createTar } from 'tar';
import { createHash, randomUUID } from 'node:crypto';
import { app } from 'electron';

import codexPackagePin from '../../../../../../tools/codex-package/latest.json';
import { probeBinaryVersion } from '../binary-version-probe.js';
import type { VendorAsset } from '../manifest.js';

const FAKE_SHA = 'b'.repeat(64);

const mocks = vi.hoisted(() => ({
  download: vi.fn(),
  backgroundDownload: vi.fn(),
  fetchManifest: vi.fn(async () => ({ app: {} })),
  cachedManifest: { current: { app: {} } as { app: Record<string, never> } | null },
  // 每个用例把要打包进 tar.gz 的源目录塞进来,download mock 现打包成归档落盘。
  archiveState: { srcDir: '' },
  asset: {
    current: {
      version: '9.9.9-test',
      file: 'pi/9.9.9-test/darwin-arm64/pi.dist.tar.gz',
      sha256: 'b'.repeat(64),
      size: 128,
    } as VendorAsset | undefined,
  },
}));

vi.mock('../../downloader/index.js', () => ({
  download: mocks.download,
  createDownloader: () => mocks.backgroundDownload,
  DownloadError: class DownloadError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
}));

vi.mock('../../manifestService.js', () => ({
  fetchManifest: mocks.fetchManifest,
  getCachedManifest: vi.fn(() => mocks.cachedManifest.current),
  getAgentRuntimeBaseUrl: () => 'https://cdn.test',
  getPlatformKey: () => 'darwin-arm64',
}));

vi.mock('../manifest.js', () => ({
  getVendorAsset: () => mocks.asset.current,
  resolveVendorAssetUrl: (base: string, asset: { file: string }) => `${base}/${asset.file}`,
}));

import { createBinaryProvisioner } from '../factory.js';

const BIN_NAME = 'pi-test-bin';

interface DownloadOpts { targetPath: string; signal?: AbortSignal }

/** download mock 成功实现:把 archiveState.srcDir 打成真实 tar.gz 落到 targetPath。 */
async function fulfillDownloadWithTarGz(opts: DownloadOpts) {
  fs.mkdirSync(path.dirname(opts.targetPath), { recursive: true });
  await createTar(
    { gzip: true, file: opts.targetPath, cwd: mocks.archiveState.srcDir },
    fs.readdirSync(mocks.archiveState.srcDir),
  );
  return {
    path: opts.targetPath,
    size: fs.statSync(opts.targetPath).size,
    sha256: FAKE_SHA,
    fromCache: false,
    durationMs: 1,
    resumedFromBytes: 0,
  };
}

function makeProvisioner(overrides?: { optionalAsset?: boolean; binaryName?: string }) {
  const { binaryName = BIN_NAME, ...configOverrides } = overrides ?? {};
  return createBinaryProvisioner({
    vendorKey: 'pi',
    manifestField: 'pi',
    installSubdir: `dir-dist-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    artifact: { kind: 'tar-gz-dir', binaryName },
    ...configOverrides,
  });
}

/** 造一个临时源目录;layout 'flat' = dist 平铺在根, 'nested' = 包在同名子目录里。 */
function stageDist(layout: 'flat' | 'nested', withBinary = true): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-dist-src-'));
  const distDir = layout === 'flat' ? root : path.join(root, BIN_NAME);
  fs.mkdirSync(path.join(distDir, 'theme'), { recursive: true });
  if (withBinary) {
    fs.writeFileSync(path.join(distDir, BIN_NAME), '#!/bin/sh\necho pi\n', { mode: 0o755 });
  }
  fs.writeFileSync(path.join(distDir, 'theme', 'dark.json'), '{}');
  return root;
}

beforeEach(() => {
  mocks.download.mockReset();
  mocks.fetchManifest.mockReset();
  mocks.fetchManifest.mockResolvedValue({ app: {} });
  mocks.cachedManifest.current = { app: {} };
  mocks.asset.current = {
    version: '9.9.9-test',
    file: 'pi/9.9.9-test/darwin-arm64/pi.dist.tar.gz',
    sha256: FAKE_SHA,
    size: 128,
  };
});

describe('createBinaryProvisioner tar-gz-dir', () => {
  // A cached Codex archive has a nested bin/codex entrypoint. Unlike download(),
  // copying a local archive does not create its parent; retain real extraction
  // and auxiliary files in this regression. Tier: unit, unique temporary files.
  it('adopts a prefetched directory package with a nested entrypoint without downloading on startup', async () => {
    const source = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-prefetch-'));
    const binaryName = path.join('bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
    const installSubdir = 'prefetch-dist-' + randomUUID();
    const installRoot = path.join(app.getPath('userData'), installSubdir);
    let cacheDirectory: string | undefined;
    try {
      fs.mkdirSync(path.join(source, 'bin'));
      fs.writeFileSync(path.join(source, binaryName), 'codex-runtime', { mode: 0o755 });
      fs.writeFileSync(path.join(source, 'codex-package.json'), '{}');
      const archivePath = path.join(source, 'payload.tar.gz');
      await createTar({ gzip: true, cwd: source, file: archivePath }, ['bin', 'codex-package.json']);
      const bytes = fs.readFileSync(archivePath);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      mocks.asset.current = { version: '9.0.0', file: 'codex-package/9.0.0/darwin-arm64/dist.tar.gz', sha256, size: bytes.length };
      cacheDirectory = path.join(app.getPath('userData'), 'agent-binary-downloads', 'codex', sha256);
      mocks.backgroundDownload.mockImplementation(async ({ targetPath }: DownloadOpts) => {
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.writeFileSync(targetPath, bytes);
        return { path: targetPath, sha256, size: bytes.length };
      });
      const provisioner = createBinaryProvisioner({
        vendorKey: 'codex', manifestField: 'codexPackage', installSubdir,
        artifact: { kind: 'tar-gz-dir', binaryName },
      });
      await expect(provisioner.prefetch({ manifest: { app: { version: '1.0.0' } } })).resolves.toBe(true);
      const result = await provisioner.prepare({ checkForUpdates: false });
      expect(result).toEqual({ ready: true, binaryPath: path.join(installRoot, '9.0.0', binaryName) });
      expect(fs.readFileSync(result.binaryPath, 'utf8')).toBe('codex-runtime');
      expect(fs.readFileSync(path.join(installRoot, '9.0.0', 'codex-package.json'), 'utf8')).toBe('{}');
      expect(mocks.download).not.toHaveBeenCalled();
      expect(fs.existsSync(cacheDirectory)).toBe(false);
    } finally {
      fs.rmSync(source, { recursive: true, force: true });
      fs.rmSync(installRoot, { recursive: true, force: true });
      if (cacheDirectory) fs.rmSync(cacheDirectory, { recursive: true, force: true });
    }
  });

  it('平铺归档:解压出完整目录、写 .verified、清理归档中间文件', async () => {
    mocks.archiveState.srcDir = stageDist('flat');
    mocks.download.mockImplementation(fulfillDownloadWithTarGz);

    const p = makeProvisioner();
    const result = await p.prepare();

    expect(result.ready).toBe(true);
    expect(path.basename(result.binaryPath)).toBe(BIN_NAME);
    const versionDir = path.dirname(result.binaryPath);
    expect(fs.existsSync(result.binaryPath)).toBe(true);
    expect(fs.existsSync(path.join(versionDir, 'theme', 'dark.json'))).toBe(true);
    expect(fs.existsSync(path.join(versionDir, '.verified'))).toBe(true);
    expect(fs.existsSync(path.join(versionDir, `${BIN_NAME}.dist.tar.gz`))).toBe(false);
    if (process.platform !== 'win32') {
      expect(fs.statSync(result.binaryPath).mode & 0o111).not.toBe(0);
    }
  });

  it('supports a nested package entrypoint such as bin/codex', async () => {
    const binaryName = path.join('bin', process.platform === 'win32' ? 'codex.exe' : 'codex');
    const sourceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-package-src-'));
    const sourceBinary = path.join(sourceRoot, binaryName);
    fs.mkdirSync(path.dirname(sourceBinary), { recursive: true });
    fs.writeFileSync(sourceBinary, '#!/bin/sh\necho codex\n', { mode: 0o755 });
    fs.writeFileSync(path.join(sourceRoot, 'codex-package.json'), '{}');
    mocks.archiveState.srcDir = sourceRoot;
    mocks.download.mockImplementation(fulfillDownloadWithTarGz);

    let installRoot: string | undefined;
    try {
      const result = await makeProvisioner({ binaryName }).prepare();

      expect(result.ready).toBe(true);
      const versionDir = path.dirname(path.dirname(result.binaryPath));
      installRoot = path.dirname(versionDir);
      expect(result.binaryPath).toBe(path.join(versionDir, binaryName));
      expect(fs.existsSync(path.join(versionDir, 'codex-package.json'))).toBe(true);
      expect(fs.existsSync(path.join(versionDir, '.verified'))).toBe(true);
      expect(fs.existsSync(path.join(versionDir, `${binaryName}.dist.tar.gz`))).toBe(false);
    } finally {
      fs.rmSync(sourceRoot, { recursive: true, force: true });
      if (installRoot) fs.rmSync(installRoot, { recursive: true, force: true });
    }
  });

  it('嵌套归档(上游 Unix 布局):内容上移到版本目录根', async () => {
    mocks.archiveState.srcDir = stageDist('nested');
    mocks.download.mockImplementation(fulfillDownloadWithTarGz);

    const p = makeProvisioner();
    const result = await p.prepare();

    expect(result.ready).toBe(true);
    const versionDir = path.dirname(result.binaryPath);
    expect(fs.statSync(result.binaryPath).isFile()).toBe(true);
    expect(fs.existsSync(path.join(versionDir, 'theme', 'dark.json'))).toBe(true);
    // 嵌套壳目录不残留
    expect(fs.existsSync(path.join(versionDir, '.dist-extract-tmp'))).toBe(false);
  });

  it('归档缺主执行文件:失败且不写 .verified', async () => {
    mocks.archiveState.srcDir = stageDist('flat', false);
    mocks.download.mockImplementation(fulfillDownloadWithTarGz);

    const p = makeProvisioner();
    const result = await p.prepare();

    expect(result.ready).toBe(false);
    const state = await p.getState();
    expect(state.status).toBe('failed');
  });

  it('拒绝 win32-arm64 资产被错误地用于当前平台', async () => {
    mocks.asset.current = {
      version: '9.9.9-test',
      file: 'pi/9.9.9-test/win32-arm64/pi.dist.tar.gz',
      sha256: FAKE_SHA,
      size: 128,
    };

    const result = await makeProvisioner({ optionalAsset: true }).prepare();

    expect(result).toEqual({ ready: false, binaryPath: '', error: 'asset_platform_mismatch' });
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('二次 prepare 命中已安装版本,不再下载', async () => {
    mocks.archiveState.srcDir = stageDist('flat');
    mocks.download.mockImplementation(fulfillDownloadWithTarGz);

    const p = makeProvisioner();
    const first = await p.prepare();
    expect(first.ready).toBe(true);
    expect(mocks.download).toHaveBeenCalledTimes(1);

    const second = await p.prepare();
    expect(second.ready).toBe(true);
    expect(second.binaryPath).toBe(first.binaryPath);
    expect(mocks.download).toHaveBeenCalledTimes(1);
  });

  it('把宿主的启动取消信号传给统一下载器', async () => {
    mocks.archiveState.srcDir = stageDist('flat');
    mocks.download.mockImplementation(fulfillDownloadWithTarGz);
    const controller = new AbortController();

    mocks.cachedManifest.current = null;
    const result = await makeProvisioner({ optionalAsset: true }).prepare({
      signal: controller.signal,
    });

    expect(result.ready).toBe(true);
    expect(mocks.fetchManifest).toHaveBeenCalledWith(undefined, controller.signal);
    expect(mocks.download).toHaveBeenCalledWith(
      expect.objectContaining({
        signal: controller.signal,
        retry: { maxAttempts: 1 },
      }),
    );
  });

  it('optionalAsset: manifest 缺字段 → peekNeedsDownload false;非 optional 保守 true', async () => {
    mocks.asset.current = undefined;
    expect(await makeProvisioner({ optionalAsset: true }).peekNeedsDownload()).toBe(false);
    expect(await makeProvisioner().peekNeedsDownload()).toBe(true);
  });
});

// Startup must adopt only verified app resources and preserve earlier managed
// installs. Real tar extraction exercises the production install lock and marker.
describe('bundled Codex startup archive', () => {
  const binaryName = path.join('bin', 'codex');

  function setup(
    archive: NonNullable<Parameters<typeof createBinaryProvisioner>[1]>,
    localVersionResolver = probeBinaryVersion,
    installSubdir = 'bundled-dist-' + randomUUID(),
  ) {
    const installRoot = path.join(app.getPath('userData'), installSubdir);
    const provisioner = createBinaryProvisioner({
      vendorKey: 'codex',
      manifestField: 'codexPackage',
      installSubdir,
      artifact: { kind: 'tar-gz-dir', binaryName },
      localVersionResolver,
    }, archive);
    return { provisioner, installRoot, installSubdir };
  }

  it.runIf(process.platform !== 'win32').each(['verified', 'existing', 'missing', 'wrong-length', 'wrong-hash', 'wrong-architecture'])(
    'prepares startup with %s resources', async (scenario) => {
      const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-bundle-fixture-'));
      const source = path.join(fixture, 'codex.tar.gz');
      fs.mkdirSync(path.join(fixture, 'bin'));
      fs.writeFileSync(path.join(fixture, binaryName), '#!/bin/sh\necho codex-cli 1.2.3\n', { mode: 0o755 });
      await createTar({ cwd: fixture, file: source, gzip: true }, ['bin']);
      const bytes = fs.readFileSync(source);
      const { provisioner, installRoot } = setup({
        source: scenario === 'missing' ? path.join(fixture, 'missing.tar.gz') : source,
        version: '1.2.3',
        platform: scenario === 'wrong-architecture' ? 'darwin-x64' : 'darwin-arm64',
        size: bytes.length + (scenario === 'wrong-length' ? 1 : 0),
        sha256: scenario === 'wrong-hash' ? FAKE_SHA : createHash('sha256').update(bytes).digest('hex'),
      });
      try {
        if (scenario === 'existing') {
          const existing = path.join(installRoot, '1.0.0');
          fs.mkdirSync(path.join(existing, 'bin'), { recursive: true });
          fs.writeFileSync(path.join(existing, binaryName), '#!/bin/sh\necho codex-cli 1.0.0\n', { mode: 0o755 });
          fs.writeFileSync(path.join(existing, '.verified'), '');
        }
        const result = await provisioner.prepare({ localOnly: true });
        if (scenario === 'verified' || scenario === 'existing') {
          const version = scenario === 'verified' ? '1.2.3' : '1.0.0';
          expect(result).toEqual({ ready: true, binaryPath: path.join(installRoot, version, binaryName) });
          expect(fs.existsSync(path.join(installRoot, version, '.verified'))).toBe(true);
          expect(fs.readdirSync(installRoot)).toEqual([version]);
        } else {
          expect(result.ready).toBe(false);
          expect(fs.readdirSync(installRoot)).toEqual([]);
        }
        expect(mocks.download).not.toHaveBeenCalled();
        expect(mocks.fetchManifest).not.toHaveBeenCalled();
      } finally {
        fs.rmSync(installRoot, { recursive: true, force: true });
        fs.rmSync(fixture, { recursive: true, force: true });
      }
    },
  );

  it('preserves an unresponsive same-version directory across cancellation and a startup retry', async () => {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-bundle-retry-'));
    fs.mkdirSync(path.join(fixture, 'bin'));
    fs.writeFileSync(path.join(fixture, binaryName), 'bundled', { mode: 0o755 });
    const source = path.join(fixture, 'codex.tar.gz');
    await createTar({ cwd: fixture, file: source, gzip: true }, ['bin']);
    const bytes = fs.readFileSync(source);
    const archive = {
      source,
      version: '1.2.3',
      platform: 'darwin-arm64',
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
    const controller = new AbortController();
    const { provisioner, installRoot, installSubdir } = setup(archive, async (binary) => {
      if (binary.includes('.bundled-')) controller.abort();
      return binary.includes('.bundled-') ? '1.2.3' : null;
    });
    const existing = path.join(installRoot, archive.version);
    const existingBinary = path.join(existing, binaryName);
    try {
      fs.mkdirSync(path.dirname(existingBinary), { recursive: true });
      fs.writeFileSync(existingBinary, 'existing', { mode: 0o755 });
      fs.writeFileSync(path.join(existing, '.verified'), '');

      expect((await provisioner.prepare({ localOnly: true, signal: controller.signal })).ready).toBe(false);
      expect(fs.readFileSync(existingBinary, 'utf8')).toBe('existing');
      expect(fs.readdirSync(installRoot)).toEqual(['1.2.3']);

      const restarted = setup(archive, async (binary) => binary.includes('.bundled-') ? '1.2.3' : null, installSubdir);
      const result = await restarted.provisioner.prepare({ localOnly: true });
      expect(result).toEqual({ ready: true, binaryPath: path.join(installRoot, '1.2.3-bundled', binaryName) });
      expect(fs.readFileSync(existingBinary, 'utf8')).toBe('existing');
      expect(fs.readFileSync(result.binaryPath, 'utf8')).toBe('bundled');
    } finally {
      fs.rmSync(installRoot, { recursive: true, force: true });
      fs.rmSync(fixture, { recursive: true, force: true });
    }
  });

  // Opt-in integration evidence for the exact official archive selected for packaging.
  const officialSource = process.env.AIBERT_TEST_CODEX_ARCHIVE;
  it.runIf(process.platform === 'darwin' && process.arch === 'arm64' && !!officialSource)(
    'executes the pinned official macOS arm64 Codex after installation', async () => {
      const { size, sha256 } = codexPackagePin.runtimeAssets['darwin-arm64'];
      const { provisioner, installRoot } = setup({
        source: officialSource!,
        version: codexPackagePin.version,
        platform: 'darwin-arm64',
        size,
        sha256,
      });
      try {
        const result = await provisioner.prepare({ localOnly: true });
        expect(result.ready).toBe(true);
        expect(await probeBinaryVersion(result.binaryPath)).toBe(codexPackagePin.version);
      } finally {
        fs.rmSync(installRoot, { recursive: true, force: true });
      }
    }, 30_000,
  );
});
