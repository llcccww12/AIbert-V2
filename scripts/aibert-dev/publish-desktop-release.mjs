import {
  copyFileSync, linkSync, lstatSync, mkdirSync, readFileSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  artifactBaseName, isExplicitVersion, PLATFORM_ARCHS, VERSIONLESS_VERSION,
} from '../../apps/desktop/scripts/ci/package-lib.mjs';
import {
  compareAppUpdateVersions, parseAppUpdateVersion,
} from '../../apps/desktop/src/main/updateVersionPolicy.ts';
import { hasRenderableContent } from '../../apps/desktop/src/shared/releaseNotesContent.ts';
import { assertSha256, sha256File } from '../../tools/shared/verify-sha256.mjs';

function explicitReleaseVersion(version) {
  return isExplicitVersion(version) && parseAppUpdateVersion(version) === version &&
    version !== VERSIONLESS_VERSION;
}

function verifyArchive(path, asset) {
  const info = lstatSync(path);
  if (!info.isFile() || info.size !== asset.size) {
    throw new Error(`更新包不存在或大小不符：${path}`);
  }
  return assertSha256({ actualHex: sha256File(path), expected: asset.sha256, label: path });
}

function publishArchive(stage, directory, sourceDirectory, asset) {
  const pending = join(stage, asset.name);
  copyFileSync(join(sourceDirectory, asset.name), pending);
  const sha256 = verifyArchive(pending, asset);
  const target = join(directory, asset.name);
  try {
    linkSync(pending, target);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    verifyArchive(target, asset);
  }
  return { sha256, size: asset.size };
}

// The feed is public. All output directories must stay inside its dedicated root.
function releaseSubdir(root, ...segments) {
  let dir = root;
  for (const segment of segments) {
    dir = join(dir, segment);
    try {
      mkdirSync(dir);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    if (!lstatSync(dir).isDirectory()) throw new Error(`发布路径不是普通目录：${dir}`);
  }
  return dir;
}

function publishJson(stage, target, value) {
  const pending = join(stage, 'publish.json');
  writeFileSync(pending, JSON.stringify(value, null, 2) + '\n');
  renameSync(pending, target);
}

function noticeIndex(path, version) {
  let versions = [];
  try {
    if (!lstatSync(path).isFile()) throw new Error(`更新说明索引不是普通文件：${path}`);
    versions = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (!Array.isArray(versions) || !versions.every(explicitReleaseVersion)) {
    throw new Error('更新说明索引包含无效版本');
  }
  const order = { older: -1, same: 0, newer: 1 };
  return [...new Set([...versions, version])].sort((a, b) => order[compareAppUpdateVersions(a, b)]);
}

function publish(buildInfoPath, noticePath) {
  const info = JSON.parse(readFileSync(buildInfoPath, 'utf8'));
  const { version, platform, arch, platformKey } = info;
  if (info.schemaVersion !== 2 || info.product !== 'aibert-desktop' ||
      info.versionless !== false || !explicitReleaseVersion(version) ||
      !['darwin', 'win32'].includes(platform) || !PLATFORM_ARCHS[platform].includes(arch) ||
      platformKey !== `${platform}-${arch}`) {
    throw new Error('需要来自 AIbert 的有版本 macOS 或 Windows build-info.json');
  }
  const base = artifactBaseName({ version, versionless: false, aibert: true });
  const mac = platform === 'darwin';
  const archiveBase = mac ? `${base}-${arch}` : base;
  const installers = mac ? [`${archiveBase}.dmg`, `${archiveBase}.zip`] : [`${base}-Setup.exe`];
  const files = Array.isArray(info.files) ? info.files : [];
  const allowed = { hotfix: [`${archiveBase}-hotfix.zip`], installer: installers };
  const assets = {};
  for (const [role, names] of Object.entries(allowed)) {
    const candidates = files.filter((file) => file?.role === role);
    const [asset] = candidates;
    if (candidates.length !== 1 || !names.includes(asset.name) ||
        !Number.isSafeInteger(asset.size) || asset.size <= 0) {
      throw new Error(`build-info.json 必须包含 ${names.join(' 或 ')} 的归档记录`);
    }
    assets[role] = asset;
  }
  const notice = noticePath ? JSON.parse(readFileSync(noticePath, 'utf8')) : null;
  if (noticePath && (notice?.version !== version || !hasRenderableContent(notice))) {
    throw new Error('更新说明必须与发布版本一致，且包含可显示的内容');
  }
  const stateDir = join(tmpdir(), 'cindy-aibert-platform-dev');
  const releaseDir = join(stateDir, 'desktop-releases');
  if (!lstatSync(stateDir).isDirectory() || !lstatSync(releaseDir).isDirectory()) {
    throw new Error('请先启动隔离后台以创建桌面发布目录');
  }

  const sourceDirectory = dirname(buildInfoPath);
  const manifestPath = join(releaseDir, `manifest-${platformKey}.json`);
  const stage = join(releaseDir, `.publish-${platformKey}`);
  try {
    mkdirSync(stage, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error(`已有该平台的发布任务，或上一次发布中断：${stage}`);
  }
  try {
    try {
      const current = JSON.parse(readFileSync(manifestPath, 'utf8')).app?.version;
      const relation = compareAppUpdateVersions(version, current);
      if (relation === 'older' || relation === 'invalid') {
        throw new Error(`发布版本 ${version} 无法覆盖当前清单版本 ${current}`);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    for (const asset of Object.values(assets)) {
      const source = join(sourceDirectory, asset.name);
      const stat = lstatSync(source);
      if (!stat.isFile() || stat.size !== asset.size) {
        throw new Error(`归档不存在或大小不符：${source}`);
      }
    }
    const archiveDir = releaseSubdir(releaseDir, 'releases', platformKey, version);
    const published = Object.fromEntries(Object.entries(assets).map(([role, asset]) => [
      role, {
        file: `releases/${platformKey}/${version}/${asset.name}`,
        ...publishArchive(stage, archiveDir, sourceDirectory, asset),
      },
    ]));

    if (notice) {
      const noticeDir = releaseSubdir(releaseDir, 'notice', platformKey);
      const indexPath = join(noticeDir, 'index.json');
      const index = noticeIndex(indexPath, version);
      publishJson(stage, join(noticeDir, `${version}.json`), notice);
      publishJson(stage, indexPath, index);
    }
    publishJson(stage, manifestPath, {
      app: {
        version,
        ...published,
      },
    });
    console.log(`已发布隔离更新 ${version} (${platformKey})`);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

try {
  const args = process.argv.slice(2);
  if (args.length < 1 || args.length > 2) {
    throw new Error('用法：node scripts/aibert-dev/publish-desktop-release.mjs <build-info.json> [更新说明.json]');
  }
  publish(...args);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
