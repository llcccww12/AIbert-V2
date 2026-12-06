import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

/** Host PATH and common installation directories, independent of the workspace and login state. */
export async function findSystemCommand(
  command: 'claude' | 'codex' | 'pi' | 'node',
  signal?: AbortSignal,
): Promise<string | null> {
  const windows = process.platform === 'win32';
  const home = homedir();
  const standardDirs = windows
    ? [path.join(home, '.local', 'bin')]
    : [
        path.join(home, '.local', 'bin'),
        path.join(home, '.npm-global', 'bin'),
        path.join(home, '.npm', 'bin'),
        ...(process.platform === 'darwin' ? ['/opt/homebrew/bin'] : []),
        '/usr/local/bin',
        '/usr/bin',
      ];
  const executable = windows ? `${command}.exe` : command;
  const directories = new Set([...(process.env.PATH ?? '').split(path.delimiter), ...standardDirs]);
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
