import path from 'node:path';

const SOURCE_DIRECTORY = 'personal-build';
const LEGACY_SOURCE_DIRECTORY = 'aibert-make';

/** New personal builds use their own store; an earlier checkout stays in place. */
export function makeSourceRoot(userData: string): string {
  return path.join(userData, SOURCE_DIRECTORY);
}

/**
 * The managed checkout. It stays on the personal baseline branch: packaging reads
 * from here, and no code task ever works in it directly.
 */
export function makeSourceCheckoutPath(userData: string): string {
  return path.resolve(makeSourceRoot(userData), 'source');
}

/** Parent of every per-task worktree; each task gets `<root>/worktrees/<runId>`. */
export function makeWorktreesRoot(userData: string): string {
  return path.resolve(makeSourceRoot(userData), 'worktrees');
}

/** The user's persistent personal baseline; every task branches from it and merges back into it. */
export const AIBERT_PERSONAL_BRANCH = 'aibert-personal';

export const AIBERT_MAKE_RUN_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

/** Task branch name; the run id is validated by the caller against AIBERT_MAKE_RUN_ID_PATTERN. */
export function makeTaskBranch(runId: string): string {
  return `aibert-make/${runId}`;
}

export function makeTaskWorktreePath(userData: string, runId: string): string {
  return path.resolve(makeWorktreesRoot(userData), runId);
}

function isTaskWorktreePath(sourceRoot: string, workingDir: string): boolean {
  const relative = path.relative(path.join(sourceRoot, 'worktrees'), path.resolve(workingDir));
  return (
    relative.length > 0 &&
    !relative.startsWith('..') &&
    !path.isAbsolute(relative) &&
    !relative.includes(path.sep) &&
    AIBERT_MAKE_RUN_ID_PATTERN.test(relative)
  );
}

export function isAIbertMakeWorktreePath(userData: string, workingDir: string): boolean {
  return isTaskWorktreePath(makeSourceRoot(userData), workingDir);
}

/** Protect both layouts without granting the personal-build harness to an inactive store. */
export function isAIbertMakeManagedWorktreePath(userData: string, workingDir: string): boolean {
  return [SOURCE_DIRECTORY, LEGACY_SOURCE_DIRECTORY].some((name) => {
    const root = path.join(userData, name);
    if (isTaskWorktreePath(root, workingDir)) return true;
    const relative = path.relative(path.join(root, 'merge-worktrees'), path.resolve(workingDir));
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(relative);
  });
}
