import { aibertDevStateDir } from './state-dir.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { linkSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { parseGetPluginResponse } from '../../packages/plugin-protocol/src/delivery.ts';
import { ghostIconMimeType, validateGhostManifest } from '../../packages/plugin-protocol/src/manifest.ts';
import { PLUGIN_MEMBER_UPLOAD_MAX_ARCHIVE_BYTES } from '../../packages/plugin-protocol/src/memberUpload.ts';
import { AIBERT_PACKAGE_EXT, isProductPackagePath } from '../../apps/desktop/src/shared/fileTypes.ts';

const requireDesktop = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const JSZip = requireDesktop('jszip');

async function readArchiveEntry(zip, path, maxBytes) {
  const entry = zip.file(path);
  if (!entry || entry.unsafeOriginalName !== path) throw new Error(`插件包缺少文件 ${path}`);
  const chunks = [];
  let length = 0;
  await pipeline(entry.nodeStream(), new Writable({
    write(chunk, _encoding, callback) {
      length += chunk.length;
      if (length > maxBytes) return callback(new Error(`插件文件 ${path} 超过 ${maxBytes} 字节`));
      chunks.push(chunk);
      callback();
    },
  }));
  return Buffer.concat(chunks);
}

function putObject(stage, object, bytes, sha256) {
  writeFileSync(stage, bytes, { flag: 'wx', mode: 0o600 });
  try { linkSync(stage, object); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const existing = lstatSync(object);
    if (!existing.isFile() || existing.size !== bytes.length ||
        createHash('sha256').update(readFileSync(object)).digest('hex') !== sha256) throw error;
  }
  // Keep the published hard link intact when reusing this staging name.
  rmSync(stage);
}

const [packagePath, id] = process.argv.slice(2);
if (!packagePath || !isProductPackagePath(packagePath) || !/^c[a-z0-9]{24}$/.test(id ?? '') || process.argv.length !== 4) {
  throw new Error(`用法 node --import tsx scripts/aibert-dev/publish-plugin.mjs <已审批的${AIBERT_PACKAGE_EXT} 文件> <固定的 c + 24 位小写字母或数字 ID>`);
}
const dir = process.env.AIBERTAI_PLUGIN_MARKET_DIR ?? join(aibertDevStateDir(), 'plugin-market');
if (!lstatSync(dir).isDirectory()) throw new Error('插件市场目录需要先由管理员创建');
const info = lstatSync(packagePath);
if (!info.isFile() || info.size <= 0 || info.size > PLUGIN_MEMBER_UPLOAD_MAX_ARCHIVE_BYTES) {
  throw new Error('插件必须是大小符合现有协议的普通文件');
}
const bytes = readFileSync(packagePath);
if (bytes.length !== info.size) throw new Error('插件大小发生变化');
const zip = await JSZip.loadAsync(bytes);
const manifestBytes = await readArchiveEntry(zip, 'ghost.json', 256 * 1024);
const rawManifest = JSON.parse(manifestBytes.toString('utf8'));
const validated = validateGhostManifest(rawManifest);
if (!validated.ok) throw new Error(validated.reason);
const manifest = validated.manifest;
if (manifest.namespace != null) throw new Error('当前部署目录只支持已审批的全员插件');
// Keep the same size ceiling as Desktop's GHOST_ICON_MAX_BYTES.
const iconBytes = manifest.icon ? await readArchiveEntry(zip, manifest.icon, 512 * 1024) : null;
if (iconBytes?.length === 0) throw new Error('插件图标为空');
const icon = iconBytes ? {
  sha256: createHash('sha256').update(iconBytes).digest('hex'),
  sizeBytes: iconBytes.length,
  mimeType: ghostIconMimeType(manifest.icon),
} : null;
const sha256 = createHash('sha256').update(bytes).digest('hex');
const plugin = parseGetPluginResponse({ schemaVersion: 2, plugin: {
  id, ghostId: manifest.id, name: manifest.name, description: manifest.description ?? null,
  author: manifest.author ?? null, scope: 'public', publisherKind: 'official',
  namespace: null, organizationId: null, defaultInstall: false,
  currentRelease: {
    id: sha256, version: manifest.version, sha256, sizeBytes: bytes.length, icon: null,
    manifest: { ...rawManifest, namespace: null }, publishedAt: new Date().toISOString(),
  },
} }).plugin;
const lock = join(dir, '.publish-lock');
writeFileSync(lock, '', { flag: 'wx', mode: 0o600 });
const stage = join(dir, `.publish-${randomUUID()}`);
try {
  const index = join(dir, 'catalog.json');
  let catalog;
  try { catalog = JSON.parse(readFileSync(index, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; catalog = []; }
  const current = catalog.find(item => item.id === id);
  if (current?.ghostId && current.ghostId !== plugin.ghostId) throw new Error('插件 ID 已绑定给其他包');
  if (current?.currentRelease?.version === manifest.version && current.currentRelease.sha256 !== sha256) {
    throw new Error('同一个版本不能发布不同内容');
  }
  putObject(stage, join(dir, `${sha256}${AIBERT_PACKAGE_EXT}`), bytes, sha256);
  if (icon) putObject(stage, join(dir, `${icon.sha256}.icon`), iconBytes, icon.sha256);
  const record = current?.currentRelease?.sha256 === sha256 ? current : plugin;
  if (current?.authorizedGroupIds !== undefined) record.authorizedGroupIds = current.authorizedGroupIds;
  record.currentRelease.manifest = { ...rawManifest, namespace: null };
  record.currentRelease.icon = icon;
  const next = [...catalog.filter(item => item.id !== id), record];
  writeFileSync(stage, JSON.stringify(next, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  renameSync(stage, index);
  console.log(`已发布部署插件 ${manifest.id}@${manifest.version}`);
} finally {
  rmSync(stage, { force: true });
  rmSync(lock, { force: true });
}
