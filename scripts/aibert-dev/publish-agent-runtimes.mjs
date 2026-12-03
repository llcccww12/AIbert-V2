import { aibertDevStateDir } from './state-dir.mjs';
import { execFileSync } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import {
  linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createGzip } from 'node:zlib';

import { binaryRelativePathFor, currentPlatformKey, isValidBinary } from '../ensure-agent-binaries.mjs';
import { verifyDirDistManifest } from '../../tools/shared/dir-dist-manifest.mjs';
import { assertSha256, sha256File } from '../../tools/shared/verify-sha256.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const runtimes = [
  ['claudeCode', 'claude', 'claude-code-bin', 'claude'],
  ['codexPackage', 'codex-package', 'codex-package-bin', 'codex'],
  ['pi', 'pi', 'pi-bin', 'pi'],
];

async function packRuntime(stage, platformKey, [field, tool, binDir, kind]) {
  const { version, runtimeAssets } = JSON.parse(readFileSync(join(root, 'tools', tool, 'latest.json')));
  const pin = runtimeAssets?.[platformKey];
  if (!/^\d+\.\d+\.\d+$/.test(version) || !/^[a-f0-9]{64}$/.test(pin?.sha256)) {
    throw new Error(`${tool} 没有 ${platformKey} 的已验收版本`);
  }
  const source = join(root, 'apps', binDir, platformKey);
  const binary = join(source, binaryRelativePathFor(kind, platformKey));
  const isDirectory = kind !== 'claude';
  const validate = () => {
    try {
      if (!isValidBinary(binary) || readFileSync(join(source, '.version'), 'utf8').trim() !== version) return false;
      if (isDirectory) {
        return readFileSync(join(source, '.asset-digest.bin'), 'utf8').trim() === pin.sha256 &&
          verifyDirDistManifest(source);
      }
      return lstatSync(binary).size === pin.size && sha256File(binary) === pin.sha256;
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  };
  if (!validate()) {
    const { ensurePlatform } = await import(`../../tools/${tool}/update.mjs`);
    await ensurePlatform({ version, platformKey, force: true });
    if (!validate()) throw new Error(`${tool} ${version} 制品与验收记录不符`);
  }
  const archive = join(stage, `${field}${isDirectory ? '.tar.gz' : '.gz'}`);
  if (isDirectory) {
    // Use the existing verified directory inventory as the archive allowlist.
    const inventory = JSON.parse(readFileSync(join(source, '.manifest'), 'utf8')).files;
    const roots = readdirSync(source).filter(name => !name.startsWith('.') && name !== 'pi.sha256.bin');
    const included = new Set(inventory.map(entry => entry.path));
    const verifyEntries = (directory, names) => {
      for (const name of names) {
        const relative = directory ? `${directory}/${name}` : name;
        const absolute = join(source, relative);
        const info = lstatSync(absolute);
        if (info.isDirectory()) verifyEntries(relative, readdirSync(absolute));
        else if (!info.isFile() || !included.has(relative)) throw new Error(`${tool} 包含未经校验的文件 ${relative}`);
      }
    };
    verifyEntries('', roots);
    execFileSync('tar', ['-czf', archive, '-C', source, '--', ...roots], {
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
  } else {
    await pipeline(createReadStream(binary), createGzip(), createWriteStream(archive));
  }
  if (!validate()) throw new Error(`${tool} 制品在打包时发生变化`);
  const sha256 = sha256File(archive);
  const size = lstatSync(archive).size;
  return { field, archive, asset: {
    version, sha256, size,
    file: `${platformKey}/${field}-${version}-${sha256}${isDirectory ? '.tar.gz' : '.gz'}`,
    ...(!isDirectory ? { binarySha256: pin.sha256 } : {}),
  } };
}

const platformKey = process.argv[2] ?? currentPlatformKey();
if (process.argv.length > 3 || !/^(darwin|win32)-(arm64|x64)$/.test(platformKey)) {
  throw new Error('用法 node scripts/aibert-dev/publish-agent-runtimes.mjs [darwin-arm64|darwin-x64|win32-x64|win32-arm64]');
}
const releases = resolve(aibertDevStateDir(), 'desktop-releases');
const feed = join(releases, 'runtimes');
const platformDir = join(feed, platformKey);
for (const directory of [join(releases, '..'), releases, feed, platformDir]) {
  if ([feed, platformDir].includes(directory)) {
    try { mkdirSync(directory); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  if (!lstatSync(directory).isDirectory()) throw new Error(`发布路径需要普通目录 ${directory}`);
}
const stage = mkdtempSync(join(feed, '.publish-'));
try {
  const entries = [];
  for (const runtime of runtimes) entries.push(await packRuntime(stage, platformKey, runtime));
  for (const { archive, asset } of entries) {
    const target = join(feed, asset.file);
    try { linkSync(archive, target); }
    catch (error) {
      if (error.code !== 'EEXIST' || !lstatSync(target).isFile()) throw error;
      assertSha256({ actualHex: sha256File(target), expected: asset.sha256, label: target });
    }
  }
  const manifest = Object.fromEntries(entries.map(({ field, asset }) => [field, asset]));
  const manifestFile = join(feed, `manifest-${platformKey}.json`);
  try {
    if (!lstatSync(manifestFile).isFile()) throw new Error('运行时清单路径需要普通文件');
    const current = JSON.parse(readFileSync(manifestFile, 'utf8'));
    const previousPi = current.pi?.version === manifest.pi.version ? current.piPrevious : current.pi;
    if (previousPi) manifest.piPrevious = previousPi;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const unpublished = join(stage, 'manifest.json');
  writeFileSync(unpublished, JSON.stringify(manifest, null, 2) + '\n');
  renameSync(unpublished, manifestFile);
  console.log(`已发布隔离运行时 ${platformKey} ${entries.map(({ field, asset }) => `${field}@${asset.version}`).join(' ')}`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
