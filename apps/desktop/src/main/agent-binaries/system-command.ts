import { constants } from 'node:fs';
import { access, readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

/** Finder launches do not source nvm's login-shell startup script. */
async function darwinNodeVersionBinDirs(home: string): Promise<string[]> {
  const root = process.env.NVM_DIR || path.join(home, '.nvm');
  if (!path.isAbsolute(root)) return [];
  const node = path.join(root, 'versions', 'node');
  const versions = await readdir(node, { withFileTypes: true }).catch(() => []);
  const ordered = versions.filter(entry => entry.isDirectory() && /^v\d+\.\d+\.\d+$/.test(entry.name))
    .map(entry => entry.name).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  const alias = (await readFile(path.join(root, 'alias', 'default'), 'utf8').catch(() => '')).trim();
  const preferred = /^v?\d+(?:\.\d+){0,2}$/.test(alias) ? 'v' + alias.replace(/^v/, '') : undefined;
  if (preferred) {
    const matchesDefault = (version: string) => version === preferred || version.startsWith(preferred + '.');
    ordered.sort((a, b) => Number(matchesDefault(b)) - Number(matchesDefault(a)));
  }
  return ordered.map(version => path.join(node, version, 'bin'));
}

/** Host PATH and common installation directories, independent of the workspace and login state. */
export async function findSystemCommand(
  command: 'claude' | 'codex' | 'pi' | 'node',
  signal?: AbortSignal,
): Promise<string | null> {
  const windows = process.platform === 'win32';
  const home = homedir();
  const nvmBinDirs = process.platform === 'darwin' && (command === 'codex' || command === 'node')
    ? await darwinNodeVersionBinDirs(home) : [];
  const standardDirs = windows
    ? [path.join(home, '.local', 'bin')]
    : [
        path.join(home, '.local', 'bin'),
        path.join(home, '.npm-global', 'bin'),
        path.join(home, '.npm', 'bin'),
        ...(process.platform === 'darwin' ? [
          '/opt/homebrew/bin',
          path.join(home, 'Library', 'pnpm'),
          path.join(home, '.volta', 'bin'),
          path.join(home, '.bun', 'bin'),
        ] : []),
        '/usr/local/bin',
        '/usr/bin',
      ];
  const executable = windows ? `${command}.exe` : command;
  const directories = new Set([...(process.env.PATH ?? '').split(path.delimiter), ...nvmBinDirs, ...standardDirs]);
  for (const directory of directories) {
    signal?.throwIfAborted();
    if (windows ? !/^[a-z]:[\\/]/i.test(directory) : !path.isAbsolute(directory)) continue;
    const candidate = path.join(directory, executable);
    // A Codex task prepends its bundled launcher to PATH. It is not a separately
    // installed CLI and must not hide a subsequent system installation.
    const parts = path.normalize(directory).split(path.sep);
    if (command === 'codex' && parts.at(-3) === 'codex-package' &&
        (parts.at(-1) === 'codex-path' || parts.at(-1) === 'bin')) continue;
    try {
      if (!(await stat(candidate)).isFile()) continue;
      await access(candidate, constants.X_OK);
      signal?.throwIfAborted();
      return candidate;
    } catch {
      signal?.throwIfAborted();
    }
  }
  return null;
}
