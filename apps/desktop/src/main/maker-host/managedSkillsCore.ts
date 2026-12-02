import { readDisabledSkillPathsForListing, skillActivationKey } from '../skillhub/activationPreferences.js';
import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import {
  activeOwnerScopeKey,
  isAppSessionBoundaryPending,
} from '../appSessionState.js';
import type { AgentDeps } from '@aibert/maker-core';
import { builtInSkillDescriptorsAsync, sharedBuiltInSkillsRoot } from './built-in-skills.js';
import { hasTrustedFirstPartySource, isTrustedPublicCindyResource } from '../plugin-runtime/ghostFirstPartyPrivilege.js';
import type { GhostFirstPartyFactsLoad, GhostFirstPartyFactsPurpose } from '../plugin-runtime/ghostFirstPartyFacts.js';
import { installedGhostStoragePart } from '../../shared/pluginIdentity.js';
import type { InstalledGhost } from '../../shared/ghost.js';
import { getAppDataDir, getUserDataDir } from '../userDataPath.js';

/**
 * AIbert-managed Skills (built-in and approved plugin Skills), shared by Desktop
 * and the Node Host. Moved verbatim from managed-skills.ts; the plugin registry
 * reads arrive as ports and the two roots come from the injected directories.
 */
export interface ManagedSkillsPorts {
  /** Installed plugins available to the active owner (Desktop: listAvailableGhostsAsync). */
  listAvailableGhosts(): Promise<InstalledGhost[]>;
  /** Re-verifies an approved Skill snapshot against its install receipt. */
  getGhostManager(): { verifyApprovedSkillSnapshot(ghost: InstalledGhost): Promise<boolean> };
  /** First-party facts for a plugin instance (Desktop: loadGhostFirstPartyFactsForGhost). */
  loadGhostFirstPartyFactsForGhost(ghostId: string, purpose: GhostFirstPartyFactsPurpose): GhostFirstPartyFactsLoad;
}

export type ManagedSkill = Awaited<ReturnType<NonNullable<AgentDeps['getManagedSkills']>>>[number] & { aibertOfficial: boolean };

export function createManagedSkills(ports: ManagedSkillsPorts) {
  /** Ownership roots for retiring private Codex links, never directories to scan. */
  async function cindyManagedSkillRoots(): Promise<string[]> {
    return [getUserDataDir(), sharedBuiltInSkillsRoot(getAppDataDir())];
  }

  const listCindyManagedSkills = async (): Promise<ManagedSkill[]> => {
    const owner = activeOwnerScopeKey();
    if (isAppSessionBoundaryPending()) throw new Error('Skill owner is changing');
    const builtIns = await builtInSkillDescriptorsAsync(getUserDataDir(), getAppDataDir());
    const skills: ManagedSkill[] = [];
    const addSkill = (directory: string, name: string, namespace: string, aibertOfficial: boolean, description?: string) => {
      try {
        // Bind the verified source itself, not a mutable discovery projection.
        const file = fs.realpathSync.native(path.join(directory, 'SKILL.md'));
        const { data } = matter(fs.readFileSync(file, 'utf8'));
        skills.push({
          kind: 'agent-skill',
          aibertOfficial,
          name,
          description:
            description ??
            (typeof data.description === 'string' ? data.description.trim() : undefined),
          source: 'skill',
          scope: 'user',
          path: file,
          enabled: true,
          claudeCommandName: `${namespace}:${name}`,
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    };
    for (const skill of builtIns) addSkill(skill.absolutePath, skill.name, 'aibert', true);
    // Reuse receipt verification. Occupants preserved in the projection directory
    // (real directories, foreign links, stale slots) are not an approval catalog.
    const manager = ports.getGhostManager();
    for (const ghost of await ports.listAvailableGhosts()) {
      if (
        !ghost.enabled ||
        !ghost.approvedSkillRoot ||
        !(await manager.verifyApprovedSkillSnapshot(ghost))
      )
        continue;
      const loaded = ports.loadGhostFirstPartyFactsForGhost(installedGhostStoragePart(ghost), 'runtime');
      const aibertOfficial = loaded.kind === 'ready' && loaded.facts.installOrigin === 'manual' &&
        loaded.facts.namespace === null && (isTrustedPublicCindyResource(loaded.facts) ||
          (loaded.facts.builtin && loaded.facts.trustedSource?.kind === 'builtin-official' &&
            hasTrustedFirstPartySource(loaded.facts)));
      for (const item of ghost.manifest.skill?.items ?? []) {
        addSkill(
          path.join(ghost.approvedSkillRoot, item.dir),
          item.name,
          `aibert-plugin-${installedGhostStoragePart(ghost)}`,
          aibertOfficial,
          item.description,
        );
      }
    }
    if (owner !== activeOwnerScopeKey() || isAppSessionBoundaryPending())
      throw new Error('Skill owner changed during discovery');
    return skills;
  };

  /** Attest from the actual installed source, never from a name or skill frontmatter. */
  async function markCindyOfficialSkills<T extends { path?: string }>(
    skills: readonly T[], remoteHostId?: string,
  ): Promise<Array<T & { aibertOfficial: boolean; enabled?: boolean }>> {
    // SSH paths belong to that machine; local installations cannot attest them.
    return attestCindyOfficialSkills(skills, remoteHostId ? [] : await listCindyManagedSkills(), remoteHostId);
  }

  return { cindyManagedSkillRoots, listCindyManagedSkills, markCindyOfficialSkills };
}

export function attestCindyOfficialSkills<T extends { path?: string }>(skills: readonly T[],
  managed: readonly { aibertOfficial?: boolean; path?: string }[], remoteHostId?: string) {
  const officialPaths = new Set(remoteHostId ? [] :
    managed.filter(skill => skill.aibertOfficial).map(skill => skill.path));
  const disabled = new Set(remoteHostId ? [] : readDisabledSkillPathsForListing());
  return skills.map(skill => {
    let aibertOfficial = false;
    // Attest by the resolved file, but keep the discovered path as the Skill's identity:
    // a task frozen with the lexical (symlink) path must still match it on resume.
    if (!remoteHostId && skill.path) {
      try {
        aibertOfficial = officialPaths.has(fs.realpathSync.native(skill.path));
      } catch { /* Missing source. */ }
    }
    return { ...skill, aibertOfficial,
      ...(!remoteHostId && skill.path && disabled.has(skillActivationKey(skill.path)) ? { enabled: false } : {}),
    };
  });
}
