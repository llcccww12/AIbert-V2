import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readlinkSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

// Inventory the delivery tree as it exists on disk, including new non-ignored files.
// Never put source lines, URL credentials or environment values in the report.
const oldName = /cindy/i;
const oldWord = /(?<![\w.@/-])cindy(?![\w-]|\.[\w-])/i;
const oldAgentTool = new RegExp('\\b' + 'cindy_' + 'helper\\b', 'i');
const oldPackageExt = /(?<![\w-])\.cindy\b/i;
const oldDeepLink = /\bcindy(?:[a-z-]+)?:\/\//i;
const oldScriptProtocol = /\b(?:cindy-script\/1|CINDY_PRECHECK_OK)\b/;
const retiredProtocolToken = new RegExp(
  '(?:\\b(?:' +
    'cindy-media://|cindy-remote-media://|cindy-ghost://|cindy-mcp-app://|' +
    'minCindyVersion|window\\.cindy(?:UI|Mobile|Composer|Viewport)?\\b|' +
    'cindy-windows-desktop-host|cindy-agent-net/|cindy-agent-net-sharing|' +
    'cindy\\.(?:quote|work-record|membership)|' +
    'x-cindy-(?:version|model-capabilities|update-channel|auth-realm|plugin-migrations|proxy-token)' +
    '))',
  'i',
);
const oldService = /(?:https?|wss?):\/\/[^\s"'<>]*\bcindy\.(?:app|cn|com\.cn)\b/i;
const oldRepository = /https?:\/\/(?:github\.com|api\.github\.com\/repos|raw\.githubusercontent\.com)\/makecindy\/cindy(?=[\s./?'"<#]|$)/i;
const oldServerSetup = /(?<![\w-])cindy-server(?![\w-])|--cindy-auth\b|\.cindy\/chat-server-dev\b|["']auth["']\s*:\s*["']cindy["']/i;
const oldCommand = /(?:^\s*(?:\$\s+)?|\b(?:usage|command)[:\s`]+)cindy-(?:host|headless)(?:-login)?(?=[\s`]|$)/i;
const oldProductHelp = /(?:反馈|登录|安装|启动|使用|下载)\s*Cindy(?![\w.-])|Cindy\s*(?:官网|官方网站|安装包|管理后台|下载页|客户端下载)|(?:download|install|launch|sign in to)\s+Cindy\b/i;
// The retired stock portrait also survived as a byte-identical, re-named
// asset in the mobile tree. Text and filename searches could not find it.
const retiredPortrait = '12923c15beac4d20e2e12135e71cd2054e99c7aa3327645f0e042373e631dbcd';

const auditFiles = new Set([
  'docs/source-delivery-brand-audit.md',
  'scripts/brand-terminology-guard.mjs',
  'scripts/check-source-brand.mjs',
]);
const attribution = /(?:^|\/)(?:LICENSE(?:S)?|NOTICE|THIRD[-_]PARTY(?:[-_]NOTICES)?)(?:[./_-]|$)|^docs\/legal\/notices\//i;
const archived = /(?:^|\/)(?:_versions|vendor|third_party|third-party|sim\/results)(?:\/|$)|^(?:docs\/(?:acceptance|archive|archives|assets|benchmarks|design-evidence|design-previews|e2e-evidence|host\/evidence|research|release-notes|verification)|prototypes\/agent-net-spike\/results|packages\/browser-control-runtime\/upstream)\//i;
const frozen = /(?:^|\/)(?:drizzle|migrations)\/|(?:lock|checksums|sbom)\.(?:json|txt|ya?ml)$|(?:^|\/)(?:Cargo\.lock|pnpm-lock\.yaml)$/i;
const fixtures = /(?:^|\/)(?:__tests__|__fixtures__|fixtures|testdata|__snapshots__)(?:\/|$)|\.(?:test|spec|snap)\./;
const upstreamReference = /makecindy\/cindy|(?:https?|wss?):\/\/[^\s"'<>]*\bcindy\.(?:app|cn|com\.cn)\b|@askmycindy/i;
const compatibility = /(?:LEGACY|legacy|compatib|migrat|fallback|旧版|兼容|迁移|历史|原始)|(?:^|[^\w])(?:\.cindy\b|cindy[-\w]*:\/\/|x-cindy-|com\.cindy\.|application\/x-xd-cindy)/i;
const currentGuide = /^(?:README(?:\.[\w-]+)?\.md$|AGENTS\.md$|docs\/(?:README\.md$|dev-rules\/|design-rules\/|product-rules\/|faq\.|feishu-store-guide\.|offline-buddy-setup\.))/i;
const localeFile = /^apps\/mobile\/src\/i18n\/locales\/[^/]+\/[^/]+\.json$|\/locales\/[^/]+\/(?:common|translation|cloud)\.json$/i;
const markdownFile = /\.(?:md|mdx|markdown)$/i;

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${result.error?.message ?? result.stderr.trim()}`);
  }
  return result.stdout;
}

function roleOf(file, line) {
  if (attribution.test(file)) return 'licence-and-attribution';
  if (file.endsWith('.podspec') && /^\s*s\.authors?\s*=/.test(line)) return 'licence-and-attribution';
  if (auditFiles.has(file)) return 'brand-audit';
  if (archived.test(file)) return 'archived-or-vendored';
  if (frozen.test(file)) return 'schema-or-lockfile';
  if (fixtures.test(file)) return 'test-or-fixture';
  if (upstreamReference.test(line)) return 'upstream-reference';
  if (compatibility.test(line)) return 'compatibility-reference';
  return 'other-source-reference';
}

function rulesForLine(file, line, visibleMarkdown, role) {
  if (role === 'brand-audit' || role === 'licence-and-attribution' || role === 'archived-or-vendored'
    || role === 'test-or-fixture' || role === 'schema-or-lockfile') return [];
  const rules = [];
  if (markdownFile.test(file) && oldServerSetup.test(line)) rules.push('old-server-reference-in-guide');
  if (visibleMarkdown !== null && oldProductHelp.test(visibleMarkdown)) rules.push('old-product-instructions');
  if (visibleMarkdown !== null && currentGuide.test(file) && oldWord.test(visibleMarkdown)
    && role === 'other-source-reference') rules.push('old-brand-in-current-guide');
  if (localeFile.test(file)) {
    const localeValue = line.replace(/^\s*"[^"]+"\s*:/, '').replace(/\\[nrt]/g, ' ');
    if (oldWord.test(localeValue) || oldAgentTool.test(localeValue)
      || oldPackageExt.test(localeValue) || oldDeepLink.test(localeValue)
      || oldScriptProtocol.test(localeValue)) {
      rules.push('old-brand-in-locale-value');
    }
  }
  if (oldAgentTool.test(line) && file !== 'docs/dev-rules/plugin-security-and-authoring.md') {
    rules.push('old-agent-tool-in-source');
  }
  if (oldScriptProtocol.test(line) && !compatibility.test(line) && !markdownFile.test(file)) {
    rules.push('old-script-protocol-in-source');
  }
  if (retiredProtocolToken.test(line) && !markdownFile.test(file)) {
    rules.push('retired-cindy-protocol-in-source');
  }
  if (oldCommand.test(line) && !compatibility.test(line)) rules.push('old-command-in-usage');
  if (/^prototypes\/.*\.html$/i.test(file) && oldWord.test(line)) rules.push('old-product-in-prototype');
  const deliveryConfig = /(?:^|\/)deploy\/|^config\/endpoint[.\w-]*\.json(?:\.example)?$/i.test(file);
  const deliveryOrigin = deliveryConfig || /(?:^|\/)(?:install-omarchy\.sh|CredentialDirectory\.kt)$/i.test(file);
  if (deliveryOrigin && (oldService.test(line) || oldRepository.test(line))) {
    rules.push('old-service-in-private-deployment');
  }
  if (deliveryConfig && /--filter\s+["']?@cindy\//i.test(line)) rules.push('old-workspace-filter-in-deployment');
  if (/(?:^|\/)(?:\.env\.example|Info\.plist|macos-input-Info\.plist)$/i.test(file)
    && oldWord.test(line) && !compatibility.test(line)) rules.push('old-brand-in-build-metadata');
  if (/^apps\/desktop\/native\/desktop-widgets\/.*\.swift$/.test(file) && oldWord.test(line)) {
    rules.push('old-brand-in-native-widget-copy');
  }
  if (/^apps\/desktop\/resources\/installer.*\.nsh$/.test(file)
    && /(?:MessageBox|LangString|!define\s+CINDY_INSTALLER_DISPLAY_NAME)\b/i.test(line)
    && oldWord.test(line)) {
    rules.push('old-brand-in-installer-copy');
  }
  if (/^apps\/desktop\/src\/main\/(?:updateService\.ts|agent-app-update\/agentAppUpdateService\.ts)$/.test(file)
    && /\b(?:message|reason):|^\s*['"`]|\breturn\s+['"`]/.test(line)
    && oldWord.test(line)) rules.push('old-brand-in-desktop-update-copy');
  return rules;
}

function checkPackageCommands(file, text, blockers) {
  if (!file.endsWith('/package.json') && file !== 'package.json') return;
  if (attribution.test(file) || archived.test(file) || fixtures.test(file)) return;
  const { bin } = JSON.parse(text);
  if (!bin || typeof bin !== 'object') return;
  for (const [name, entry] of Object.entries(bin)) {
    if (/^cindy(?:-|$)/i.test(name) && bin[name.replace(/^cindy/i, 'aibert')] !== entry) {
      blockers.push({ file, rule: 'old-command-without-aibert-entry' });
    }
  }
}

function inspectFile(root, file, report) {
  const input = path.join(root, file);
  let info;
  try {
    info = lstatSync(input);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return; // Removed in this working tree.
    throw error;
  }
  report.pathsScanned++;
  if (oldName.test(file)) report.blockers.push({ file, rule: 'old-name-in-delivery-path' });
  if (info.isSymbolicLink()) {
    report.symlinksScanned++;
    if (oldName.test(readlinkSync(input))) report.blockers.push({ file, rule: 'old-name-in-link-target' });
    return;
  }
  if (!info.isFile()) return;
  const data = readFileSync(input);
  if (/\.(?:png|jpe?g|webp)$/i.test(file) && createHash('sha256').update(data).digest('hex') === retiredPortrait) {
    report.blockers.push({ file, rule: 'retired-stock-portrait' });
  }
  if (data.includes(0)) {
    report.binaryFiles++;
    return;
  }
  report.textFiles++;
  const text = data.toString('utf8');
  if (!oldName.test(text)) return;
  const markdown = markdownFile.test(file);
  const references = {};
  let fence = '';
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const marker = markdown ? /^\s*(`{3,}|~{3,})/.exec(line)?.[1] : null;
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = '';
    }
    if (!oldName.test(line)) continue;
    const role = roleOf(file, line);
    const number = index + 1;
    (references[role] ??= []).push(number);
    const visible = markdown && !fence ? line.replace(/`[^`]*`|\]\([^)]*\)/g, ' ') : null;
    for (const rule of rulesForLine(file, line, visible, role)) report.blockers.push({ file, line: number, rule });
  }
  checkPackageCommands(file, text, report.blockers);
  report.matches.push({ file, references });
}

try {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--json')) throw new Error('Usage: node scripts/check-source-brand.mjs [--json]');
  const root = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
  const files = [...new Set(git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean))].sort();
  const report = { pathsScanned: 0, textFiles: 0, binaryFiles: 0, symlinksScanned: 0, matches: [], blockers: [] };
  for (const file of files) inspectFile(root, file, report);
  if (args.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`[source-brand] ${report.pathsScanned} delivery paths checked, ${report.matches.length} text files with old-name references`);
    for (const { file, line, rule } of report.blockers) console.error(`  ${file}${line ? ':' + line : ''} — ${rule}`);
    console.log(`[source-brand] ${report.blockers.length} release-surface findings. Use --json for the complete reference inventory.`);
  }
  if (report.blockers.length) process.exitCode = 1;
} catch (error) {
  console.error(`[source-brand] audit could not finish: ${error.message}`);
  process.exitCode = 1;
}
