import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { validateGhostManifest } from '../../packages/plugin-protocol/src/manifest.ts';

const sourceVersion = '0.7.12';
const sourceSha256 = '358f59ad226c1e630fa441ca8611ed289c8e8915004b7c0dc48109bba5fbbcb7';
const version = '0.7.14';
const name = 'Antigravity 执行引擎';
const englishName = 'Antigravity ACP';
const minHostVersion = '0.1.16';
const [sourcePath, output] = process.argv.slice(2);
if (process.argv.length !== 4 || path.extname(output ?? '') !== '.aibert') {
  throw new Error('Usage: node --import tsx scripts/aibert-dev/package-antigravity.mjs <market-release-0.7.12> <output.aibert>');
}

const bytes = readFileSync(sourcePath);
if (createHash('sha256').update(bytes).digest('hex') !== sourceSha256) {
  throw new Error('Source package does not match the approved AIbert market release.');
}

const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const JSZip = require('jszip');
const source = await JSZip.loadAsync(bytes, { checkCRC32: true });
const { minAIbertVersion, ...manifest } = JSON.parse(await source.file('ghost.json').async('string'));
if (manifest.id !== 'cindy-antigravity-acp' || manifest.version !== sourceVersion) {
  throw new Error('Unexpected market release identity.');
}

const archive = new JSZip();
const add = (file, content) => archive.file(file, content, {
  createFolders: false, date: new Date('2026-12-02T00:00:00Z'), unixPermissions: 0o100644,
});
const packageManifest = {
  ...manifest,
  version,
  name,
  minHostVersion,
  // Older private markets still require this compatibility field on schema 3.
  minAIbertVersion: minHostVersion,
  description: 'Run AIbert tasks through the Antigravity command-line agent installed on this computer.',
  whenToUse: 'Use this engine to run AIbert tasks through the local Antigravity CLI.',
  releaseNotes: 'Renamed the plugin to identify the Antigravity integration in the enterprise catalog.',
  // The raw harness name participates in existing permission receipts.
  harnesses: manifest.harnesses.map(harness => ({
    ...harness,
    locales: Object.fromEntries(['en', 'zh-CN', 'de', 'es', 'fr', 'ja', 'ko', 'pt'].map(locale => [
      locale, { ...harness.locales?.[locale], name: locale === 'zh-CN' ? name : englishName },
    ])),
  })),
};
const validated = validateGhostManifest(packageManifest);
if (!validated.ok) throw new Error(validated.reason);

for (const entry of Object.values(source.files)) {
  const file = entry.name;
  if (entry.dir || file === 'ghost.json' || file === manifest.icon || /^README.*\.md$/.test(file)) continue;
  if (file.startsWith('locales/')) {
    const locale = JSON.parse((await entry.async('string')).replace(/\bCindy\b/g, 'AIbert'));
    add(file, `${JSON.stringify({ ...locale, name: file === 'locales/zh-CN.json' ? name : englishName }, null, 2)}\n`);
  } else if (file === 'settings.html') {
    add(file, (await entry.async('string')).replace('class="title">Antigravity<', `class="title">${englishName}<`));
  } else if (file === 'settings.js') {
    add(file, (await entry.async('string')).replace(/\bCindy\b/g, 'AIbert')
      .replaceAll('模型供应商 → Antigravity', `模型供应商 → ${name}`)
      .replaceAll('→ Antigravity', `→ ${englishName}`));
  } else if (file === 'main.js') {
    add(file, (await entry.async('string')).replaceAll('Cindy Orca', 'AIbert Orca'));
  } else if (file === 'NOTICE') {
    add(file, `${await entry.async('string')}\nAIbert adaptation of Antigravity ACP ${sourceVersion}.\nChanged display assets, settings copy and the minimum AIbert Desktop version.\n`);
  } else {
    add(file, await entry.async('nodebuffer'));
  }
}

add('ghost.json', `${JSON.stringify(packageManifest, null, 2)}\n`);
add(manifest.icon, readFileSync(new URL('../../apps/desktop/resources/icon-albert.png', import.meta.url)));
add('README.md', '# Antigravity ACP\n\nUse the plugin settings to detect or install the Antigravity CLI. Open Settings → Model Providers → Antigravity ACP to connect the account for the CLI. The engine then appears in the task model picker.\n');
add('README.zh-CN.md', '# Antigravity 执行引擎\n\n在插件设置里检测或安装 Antigravity CLI。打开「设置 → 模型供应商 → Antigravity 执行引擎」连接 CLI 账号，然后在任务模型选择器中选择该执行引擎。\n');

writeFileSync(output, await archive.generateAsync({ type: 'nodebuffer', platform: 'UNIX', compression: 'DEFLATE' }), { flag: 'wx', mode: 0o600 });
console.log(`Packaged ${name}@${version} to ${path.resolve(output)}`);
