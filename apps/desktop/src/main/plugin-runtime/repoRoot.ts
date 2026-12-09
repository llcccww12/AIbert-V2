import fs from 'node:fs';
import path from 'node:path';

export const PLUGIN_RUNTIME_DIR = 'plugin-runtime';
export const PREVIOUS_PLUGIN_RUNTIME_DIR = 'aibert-brain';

/** Detect directory entries without following a link, including a dangling one. */
export function ghostRepoRootEntryExists(file: string): boolean {
  return fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
}

/** Read-only selection for the Host and owner recovery before Desktop adopts the new name. */
export function locateInstalledGhostRepoRoot(ownerRoot: string): string {
  const root = path.join(ownerRoot, PLUGIN_RUNTIME_DIR);
  const previous = path.join(ownerRoot, PREVIOUS_PLUGIN_RUNTIME_DIR);
  return !ghostRepoRootEntryExists(root) && ghostRepoRootEntryExists(previous) ? previous : root;
}

export interface GhostRepoRootDeps {
  /** userData 绝对路径(生产:app.getPath('userData'))。 */
  userDataDir: string;
  exists(p: string): boolean;
  rename(from: string, to: string): void;
  log: {
    info(...args: unknown[]): void;
    warn(...args: unknown[]): void;
  };
}

export interface GhostRepoRootCacheEntry {
  ownerScopeKey: string;
  rootDir: string;
}

/** Move a legacy owner repository as a unit before first use. If both entries
 * exist, use the current one and preserve the previous directory. */
export function resolveGhostRepoRoot(deps: GhostRepoRootDeps): string {
  const root = path.join(deps.userDataDir, PLUGIN_RUNTIME_DIR);
  const previous = [PREVIOUS_PLUGIN_RUNTIME_DIR, 'brain']
    .map(name => path.join(deps.userDataDir, name))
    .find(deps.exists);
  if (!previous) return root;
  if (deps.exists(root)) {
    deps.log.warn('both legacy and new ghost repo dirs exist, using new dir', { previous, root });
    return root;
  }
  try {
    deps.rename(previous, root);
    deps.log.info('ghost repo dir migrated', { from: previous, to: root });
    return root;
  } catch (error) {
    deps.log.warn('ghost repo dir migration failed', { previous, root, error: String(error) });
    return deps.exists(root) ? root : previous;
  }
}

/** Never relocate a symbolic link as an installed repository. */
export function renameLegacyGhostRepoRoot(previous: string, root: string): void {
  if (!fs.lstatSync(path.dirname(previous)).isDirectory() ||
      !fs.lstatSync(previous).isDirectory() || ghostRepoRootEntryExists(root)) {
    throw new Error('plugin repository migration requires a regular owner and source directory and an unused destination');
  }
  fs.renameSync(previous, root);
}

/** Cache the resolved repository root only for the owner scope that produced it. */
export function resolveCachedGhostRepoRoot(
  cache: GhostRepoRootCacheEntry | null,
  ownerScopeKey: string,
  deps: GhostRepoRootDeps,
): GhostRepoRootCacheEntry {
  if (cache?.ownerScopeKey === ownerScopeKey) return cache;
  return {
    ownerScopeKey,
    rootDir: resolveGhostRepoRoot(deps),
  };
}
