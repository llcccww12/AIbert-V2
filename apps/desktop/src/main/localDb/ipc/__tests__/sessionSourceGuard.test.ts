import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { assertRendererSessionSourceAllowed } from '../sessionSourceGuard';

const userData = path.resolve('C:\\Users\\me\\AppData\\Roaming\\Cindy');
const worktree = path.join(userData, 'personal-build', 'worktrees', 'run-1');
const checkout = path.join(userData, 'personal-build', 'source');

describe('assertRendererSessionSourceAllowed', () => {
  it('lets ordinary creates through without a source', () => {
    expect(() =>
      assertRendererSessionSourceAllowed({
        source: undefined,
        workingDir: 'C:\\repo',
        remoteHostId: null,
        userData,
      }),
    ).not.toThrow();
  });

  it('rejects the Cindy Make purpose even for a managed task worktree while disabled', () => {
    for (const workingDir of [
      worktree,
      checkout,
      'C:\\repo',
      undefined,
      path.join(userData, 'personal-build', 'worktrees'),
      path.join(worktree, 'apps'),
      path.join(userData, 'personal-build', 'worktrees', '..', 'source'),
    ]) {
      expect(() =>
        assertRendererSessionSourceAllowed({
          source: 'aibert-make',
          workingDir,
          remoteHostId: null,
          userData,
        }),
      ).toThrow(/\[UNSUPPORTED_CAPABILITY\]/);
    }
  });

  it('rejects remote hosts and every other renderer-requested source', () => {
    expect(() =>
      assertRendererSessionSourceAllowed({
        source: 'aibert-make',
        workingDir: worktree,
        remoteHostId: 'build-box',
        userData,
      }),
    ).toThrow(/\[UNSUPPORTED_CAPABILITY\]/);
    for (const source of ['bot', 'review', 'desktop']) {
      expect(() =>
        assertRendererSessionSourceAllowed({
          source,
          workingDir: worktree,
          remoteHostId: null,
          userData,
        }),
      ).toThrow(/\[UNSUPPORTED_CAPABILITY\]/);
    }
  });
});
