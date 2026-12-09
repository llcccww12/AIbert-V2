import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const guard = fileURLToPath(new URL('../brand-terminology-guard.mjs', import.meta.url));
const sourceGuard = fileURLToPath(new URL('../check-source-brand.mjs', import.meta.url));

// Real CLI and pipe, synthetic Git output and virtual files: no dependency on
// checkout size or thousands of filesystem fixtures (#8132). The existing brand
// identity tests only cover static mirrors, so this needs its own CLI fixture.
function runGuard(mode) {
  const producer = "process.stdout.write(('virtual-' + 'a'.repeat(200) + '\\0').repeat(6000) + 'tail.txt\\0')";
  const preload = [
    "import cp from 'node:child_process';",
    "import fs from 'node:fs';",
    "import { syncBuiltinESMExports } from 'node:module';",
    'const originalSpawn = cp.spawnSync;',
    'const originalRead = fs.readFileSync;',
    'const mode = ' + JSON.stringify(mode) + ';',
    'cp.spawnSync = (_command, _args, options) => {',
    "  if (mode === 'spawn-error') return { status: 0, error: Object.assign(new Error('synthetic buffer failure'), { code: 'ENOBUFS' }), stdout: Buffer.alloc(0) };",
    "  if (mode === 'git-error') return { status: 128, stderr: Buffer.from('not a git repository') };",
    "  if (_args.includes('--others')) return { status: 0, stdout: Buffer.alloc(0) };",
    '  return originalSpawn(process.execPath, ["-e", ' + JSON.stringify(producer) + '], options);',
    '};',
    "fs.readFileSync = (file, ...args) => String(file).startsWith('virtual-') || file === 'tail.txt' ? Buffer.from(file === 'tail.txt' && mode === 'violation' ? 'XDT' + ' Maker' : '') : originalRead(file, ...args);",
    'syncBuiltinESMExports();',
  ].join('\n');
  return spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload), guard], {
    encoding: 'utf8',
  });
}

test('brand CLI scans a Git listing larger than 1 MiB, including the last file', () => {
  const clean = runGuard('clean');
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /PASS/);
  const violation = runGuard('violation');
  assert.equal(violation.status, 1);
  assert.match(violation.stderr, /tail\.txt:1:1/);
});

test('brand CLI rejects spawn errors even when the exit status is zero', () => {
  const result = runGuard('spawn-error');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ENOBUFS/);
  assert.doesNotMatch(result.stdout, /PASS/);
});

test('brand CLI preserves Git failure diagnostics', () => {
  const result = runGuard('git-error');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /exit 128/);
  assert.match(result.stderr, /not a git repository/);
});

test('brand CLI rejects working-tree source paths with the retired name', (t) => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'brand-path-guard-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  const write = (relativePath, content = '') => {
    const target = path.join(cwd, relativePath);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  const scan = () => spawnSync(process.execPath, [guard], { cwd, encoding: 'utf8' });

  git('init', '-q');
  write('.gitignore', 'apps/desktop/resources/tools/\n');
  write('apps/cindy-migrated.ts');
  write('docs/Cindy-history.md', 'Cindy upstream history');
  git('add', '--', '.gitignore', 'apps/cindy-migrated.ts', 'docs/Cindy-history.md');
  rmSync(path.join(cwd, 'apps/cindy-migrated.ts'));
  write('apps/migrated.ts');
  write('apps/desktop/resources/tools/cindy-generated.cjs');
  assert.equal(scan().status, 0);

  write('apps/desktop/CiNdY-tracked.ts');
  write('packages/CINDY-module/src/index.ts');
  write('deploy/bootstrap/Cindy-new.sh');
  git('add', '--', 'apps/desktop/CiNdY-tracked.ts');
  const result = scan();
  assert.equal(result.status, 1, result.stderr);
  for (const file of ['apps/desktop/CiNdY-tracked.ts', 'packages/CINDY-module/src/index.ts', 'deploy/bootstrap/Cindy-new.sh']) {
    assert.ok(result.stderr.includes(file), result.stderr);
  }
  assert.doesNotMatch(result.stderr, /cindy-migrated|cindy-generated|Cindy-history/);
});

// Whole-source delivery audit: the prior guard skipped some paths and deployment defaults.
// One untracked endpoint example and one tracked legacy alias exercise CLI reporting and exit status.
test('source audit reports retained references and rejects private deployment findings', (t) => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'source-brand-audit-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  const write = (name, text) => {
    const file = path.join(cwd, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const audit = () => spawnSync(process.execPath, [sourceGuard, '--json'], { cwd, encoding: 'utf8' });
  git('init', '-q');
  write('NOTICE', 'Cindy\n');
  write('apps/host/package.json', JSON.stringify({ bin: { 'aibert-host': 'index.js', 'cindy-host': 'index.js' } }));
  write('docs/dev-rules/group-wire-format.md', '兼容旧历史中的 `cindy.membership` 卡片。\n');
  git('add', '--', 'NOTICE', 'apps/host/package.json');
  const clean = audit();
  assert.equal(clean.status, 0, clean.stderr);
  assert.deepEqual(JSON.parse(clean.stdout).matches[0], {
    file: 'NOTICE', references: { 'licence-and-attribution': [1] },
  });

  write('config/endpoint.private.json.example', '{"service":"https://old.cindy.app"}\n');
  write('docs/guide.md', 'Usage: `cindy-host serve`\n');
  // The old check stripped Markdown links and skipped their fenced setup commands.
  write('docs/dev-rules/chat-server-local-test.md', [
    '旧服务见 [仓库](https://github.com/xindong/cindy-server)。',
    '```sh',
    'pnpm dev:local --cindy-auth',
    '```',
    '```json',
    '{"baseUrl":"http://127.0.0.1:3018","auth":"cindy"}',
    '```',
  ].join('\n'));
  write('apps/desktop/src/main/updateService.ts', 'const state = { reason: "Restart Cindy." };\n');
  write('apps/desktop/src/renderer/i18n/locales/zh-CN/cloud.json', '{"deviceLabel":"云端 Cindy"}\n');
  // Release guard: a mobile namespace with an escaped newline still exposes the old name.
  write('apps/mobile/src/i18n/locales/ko/devices.json', JSON.stringify({ widgetGuide: '설정\nCindy를 검색하세요.' }));
  write('aibert-platform/deploy/relay.Dockerfile', 'RUN pnpm --filter @cindy/relay build\n');
  // Hardened blind-spot checks: .cindy / cindy:// / cindy_helper in locales must not be
  // exempted by compatibility keywords; native widgets, installer copy, and script protocol are guarded.
  write('apps/desktop/src/renderer/i18n/locales/de/common.json', JSON.stringify({
    legacyHint: 'Import a legacy .cindy package or open cindy://settings-link/general',
  }));
  write('apps/desktop/src/main/agentTool.ts', 'const server = "' + 'cindy_' + 'helper";\n');
  write('apps/desktop/src/main/scheduler-host/runner.ts', 'const proto = "cindy-script/1";\n');
  write('apps/desktop/src/main/media.ts', 'const uri = "cindy-media://blobs/1";\n');
  write('apps/desktop/native/desktop-widgets/MacWidgetSupport.swift', 'let body = "Cindy에 로그인하면";\n');
  write('apps/desktop/resources/installer-directory-messages.nsh', '!define CINDY_INSTALLER_DISPLAY_NAME "Cindy"\n');
  const blocked = audit();
  assert.equal(blocked.status, 1, blocked.stderr);
  assert.deepEqual(JSON.parse(blocked.stdout).blockers, [
    { file: 'aibert-platform/deploy/relay.Dockerfile', line: 1, rule: 'old-workspace-filter-in-deployment' },
    { file: 'apps/desktop/native/desktop-widgets/MacWidgetSupport.swift', line: 1, rule: 'old-brand-in-native-widget-copy' },
    { file: 'apps/desktop/resources/installer-directory-messages.nsh', line: 1, rule: 'old-brand-in-installer-copy' },
    { file: 'apps/desktop/src/main/agentTool.ts', line: 1, rule: 'old-agent-tool-in-source' },
    { file: 'apps/desktop/src/main/media.ts', line: 1, rule: 'retired-cindy-protocol-in-source' },
    { file: 'apps/desktop/src/main/scheduler-host/runner.ts', line: 1, rule: 'old-script-protocol-in-source' },
    { file: 'apps/desktop/src/main/updateService.ts', line: 1, rule: 'old-brand-in-desktop-update-copy' },
    { file: 'apps/desktop/src/renderer/i18n/locales/de/common.json', line: 1, rule: 'old-brand-in-locale-value' },
    { file: 'apps/desktop/src/renderer/i18n/locales/zh-CN/cloud.json', line: 1, rule: 'old-brand-in-locale-value' },
    { file: 'apps/mobile/src/i18n/locales/ko/devices.json', line: 1, rule: 'old-brand-in-locale-value' },
    { file: 'config/endpoint.private.json.example', line: 1, rule: 'old-service-in-private-deployment' },
    { file: 'docs/dev-rules/chat-server-local-test.md', line: 1, rule: 'old-server-reference-in-guide' },
    { file: 'docs/dev-rules/chat-server-local-test.md', line: 3, rule: 'old-server-reference-in-guide' },
    { file: 'docs/dev-rules/chat-server-local-test.md', line: 6, rule: 'old-server-reference-in-guide' },
    { file: 'docs/guide.md', line: 1, rule: 'old-command-in-usage' },
  ]);
  assert.doesNotMatch(blocked.stdout, /https:\/\//);
});

// Hardened terminology guard: catches retired helper tool identifier and old brand/suffix/scheme
// in both desktop and mobile locales while preserving explicit test/doc exemptions.
test('brand CLI rejects retired helper identifier and old brand tokens in desktop and mobile locales', (t) => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'brand-locale-guard-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  const write = (relativePath, content) => {
    const target = path.join(cwd, relativePath);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  const scan = () => spawnSync(process.execPath, [guard], { cwd, encoding: 'utf8' });

  git('init', '-q');
  write('apps/desktop/src/renderer/i18n/locales/en/common.json', JSON.stringify({
    mention: 'Post on X mentioning @askmycindy',
    clean: 'Welcome to {{appName}} (.aibert)',
  }));
  write('apps/desktop/src/main/__tests__/legacy.test.ts', 'const legacy = "' + 'cindy_' + 'helper";\n');
  git('add', '--', '.');
  assert.equal(scan().status, 0);

  write('apps/desktop/src/renderer/i18n/locales/de/common.json', JSON.stringify({
    pkg: 'Import .cindy file',
  }));
  write('apps/mobile/src/i18n/locales/ko/devices.json', JSON.stringify({
    guide: 'Cindy에 로그인하세요',
  }));
  git('add', '--', '.');
  const localeBlocked = scan();
  assert.equal(localeBlocked.status, 1);
  assert.match(localeBlocked.stderr, /de\/common\.json.*pkg/);
  assert.match(localeBlocked.stderr, /ko\/devices\.json.*guide/);

  write('apps/desktop/src/renderer/i18n/locales/de/common.json', JSON.stringify({ pkg: 'Import .aibert file' }));
  write('apps/mobile/src/i18n/locales/ko/devices.json', JSON.stringify({ guide: '{{appName}}에 로그인하세요' }));
  write('apps/desktop/src/main/tool.ts', 'const mcp = "' + 'cindy_' + 'helper";\n');
  git('add', '--', '.');
  const helperBlocked = scan();
  assert.equal(helperBlocked.status, 1);
  assert.match(helperBlocked.stderr, /tool\.ts:1.*aibert_helper/);
});
