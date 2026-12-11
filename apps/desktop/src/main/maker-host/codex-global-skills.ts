import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';

import { canonicalBuiltInSkillName, CINDY_BUILT_IN_SKILL_NAMES } from '../../shared/builtInSkillIdentity.js';
import { legacySharedBuiltInSkillsRoot, sharedBuiltInSkillsRoot, validActiveBundle } from './built-in-skill-activation.js';
import {
  ensureDirectoryLink,
  isDirectory,
  isSameOrInside,
  normalizeForCompare,
  realPathOrNull,
  removeManagedLink,
  type ManagedLinkStatus,
} from './managed-dir-links.js';

export const CODEX_LEGACY_CODEX_SKILLS_LINK_NAME = 'xdt-codex';
export const CODEX_SHARED_AGENTS_SKILLS_LINK_NAME = 'xdt-agents';

type SourceName = 'codex' | 'agents' | `aibert-${string}`;
type LinkStatus = ManagedLinkStatus;

export interface CodexGlobalSkillSourceResult {
  name: SourceName;
  source: string;
  link: string;
  status: LinkStatus;
  reason?: string;
}

export interface CodexGlobalSkillsPrepareResult {
  codexHome: string;
  skillsDir: string;
  changed: boolean;
  sources: CodexGlobalSkillSourceResult[];
  warnings: string[];
}

export interface CodexGlobalSkillsOptions {
  homeDir?: string;
  /** Owned storage roots, used only to recognize obsolete projections. */
  managedRoots?: readonly string[];
  managedSkills?: readonly { path?: string; claudeCommandName: string }[];
  builtInStorage?: { appDataDir: string; userDataDir: string };
}

export function codexManagedSkillLinkName(command: string): `aibert-${string}` {
  return `aibert-${encodeURIComponent(command)}`;
}

function builtInRelativeTarget(linkName: string, target: string, root: string): string | undefined {
  const relative = path.relative(normalizeForCompare(root), normalizeForCompare(target));
  const [versions, bundle, name, ...rest] = relative.split(path.sep);
  if (versions !== '.versions' || !validActiveBundle(bundle) || !name || rest.length) return;
  const canonical = canonicalBuiltInSkillName(name);
  if (CINDY_BUILT_IN_SKILL_NAMES.some((skill) => skill === canonical)
    && linkName === codexManagedSkillLinkName(`aibert:${canonical}`)) return relative;
}

async function ensureBuiltInBridge(userDataDir: string, source: string): Promise<string> {
  // The previous release treats targets under this profile's shared-system-skills
  // as its own. It can replace each link on downgrade using the same CODEX_HOME.
  const managed = path.join(userDataDir, 'managed-agent-skills');
  const codex = path.join(managed, 'codex');
  for (const directory of [managed, codex]) {
    await fsp.mkdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    if (!(await fsp.lstat(directory)).isDirectory()) {
      throw new Error('Unexpected directory at the Codex built-in Skill bridge');
    }
  }
  const bridge = path.join(codex, 'shared-system-skills');
  await fsp.symlink(source, bridge, process.platform === 'win32' ? 'junction' : 'dir').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  const target = await fsp.readlink(bridge);
  if (normalizeForCompare(path.resolve(path.dirname(bridge), target)) !== normalizeForCompare(source)) {
    throw new Error('Unexpected target at the Codex built-in Skill bridge');
  }
  return bridge;
}

function isManagedSkillTarget(target: string, roots: readonly string[]): boolean {
  const normalized = normalizeForCompare(target);
  if (!roots.some((root) => isSameOrInside(normalized, normalizeForCompare(root)))) return false;
  const segments = normalized.split(path.sep);
  return (
    segments.includes('shared-system-skills') ||
    segments.some(
      (segment, index) =>
        (segment === 'ghost-install-state' &&
          ['skill-snapshots', 'agent-skills'].includes(segments[index + 1] ?? '')) ||
        (segment === 'managed-agent-skills' && segments[index + 1] === 'cindy'),
    )
  );
}

async function cleanupLegacyAggregate(codexHome: string): Promise<void> {
  const legacyScanEntry = path.join(codexHome, 'skills', 'xdt-global');
  await removeManagedLink(legacyScanEntry);

  const legacyAggregateDir = path.join(codexHome, 'global_skills');
  let entries: string[];
  try {
    entries = await fsp.readdir(legacyAggregateDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }

  const removableNames = new Set(['codex', 'agents']);
  for (const entry of entries) {
    if (!removableNames.has(entry)) return;
    const entryPath = path.join(legacyAggregateDir, entry);
    try {
      const stat = await fsp.lstat(entryPath);
      if (!stat.isSymbolicLink()) return;
    } catch {
      return;
    }
  }

  for (const entry of entries) {
    await removeManagedLink(path.join(legacyAggregateDir, entry));
  }
  await fsp.rmdir(legacyAggregateDir).catch(() => undefined);
}

export function codexGlobalSkillsPaths(codexHome: string, homeDir = os.homedir()) {
  const skillsDir = path.join(codexHome, 'skills');
  return {
    codexHome,
    skillsDir,
    legacyCodexSkillsLink: path.join(skillsDir, CODEX_LEGACY_CODEX_SKILLS_LINK_NAME),
    sharedAgentsSkillsLink: path.join(skillsDir, CODEX_SHARED_AGENTS_SKILLS_LINK_NAME),
    legacyCodexSkillsDir: path.join(homeDir, '.codex', 'skills'),
    sharedAgentsSkillsDir: path.join(homeDir, '.agents', 'skills'),
  };
}

export async function prepareCodexGlobalSkillsLinks(
  codexHome: string,
  opts: CodexGlobalSkillsOptions = {},
): Promise<CodexGlobalSkillsPrepareResult> {
  const paths = codexGlobalSkillsPaths(codexHome, opts.homeDir);
  await fsp.mkdir(paths.codexHome, { recursive: true });
  await fsp.mkdir(paths.skillsDir, { recursive: true });

  const warnings: string[] = [];
  let changed = false;
  await cleanupLegacyAggregate(paths.codexHome);

  const skillsDirReal = await realPathOrNull(paths.skillsDir);
  const sourceDefs: Array<{ name: SourceName; source: string; link: string }> = [
    { name: 'codex', source: paths.legacyCodexSkillsDir, link: paths.legacyCodexSkillsLink },
    { name: 'agents', source: paths.sharedAgentsSkillsDir, link: paths.sharedAgentsSkillsLink },
    ...(opts.managedSkills ?? []).flatMap((skill) =>
      skill.path
        ? [
            {
              name: codexManagedSkillLinkName(skill.claudeCommandName),
              source: path.dirname(skill.path),
              link: path.join(paths.skillsDir, codexManagedSkillLinkName(skill.claudeCommandName)),
            },
          ]
        : [],
    ),
  ];

  // Never expose a whole projection directory: preserved conflicts in it are
  // not approved skills. Retire old aggregates and obsolete individual links.
  const desiredLinks = new Set(sourceDefs.map((source) => source.link));
  const ownedRoots = [...(opts.managedRoots ?? [])];
  for (const root of opts.managedRoots ?? []) {
    const realRoot = await realPathOrNull(root);
    if (realRoot) ownedRoots.push(realRoot);
  }
  const storage = opts.builtInStorage;
  const currentRoot = storage ? sharedBuiltInSkillsRoot(storage.appDataDir) : undefined;
  const currentRealRoot = currentRoot && await realPathOrNull(currentRoot);
  const legacyRoot = storage ? legacySharedBuiltInSkillsRoot(storage.appDataDir) : undefined;
  const legacyRealRoot = legacyRoot && await realPathOrNull(legacyRoot);
  let builtInBridge: string | undefined;
  const foreignLinks = new Set<string>();
  for (const entry of await fsp.readdir(paths.skillsDir)) {
    if (!entry.startsWith('aibert-') && !entry.startsWith('cindy-')) continue;
    const link = path.join(paths.skillsDir, entry);
    if (!(await fsp.lstat(link)).isSymbolicLink()) continue;
    const rawTarget = await fsp.readlink(link);
    const target = path.resolve(paths.skillsDir, rawTarget);
    const legacyBuiltIn = (legacyRoot && builtInRelativeTarget(entry, target, legacyRoot))
      || (legacyRealRoot && builtInRelativeTarget(entry, target, legacyRealRoot));
    if (!legacyBuiltIn && !isManagedSkillTarget(target, ownedRoots)) {
      foreignLinks.add(link);
      continue;
    }
    if (!desiredLinks.has(link) && (await fsp.readlink(link)) === rawTarget) {
      changed = (await removeManagedLink(link)) || changed;
    }
  }

  const sources: CodexGlobalSkillSourceResult[] = [];
  for (const sourceDef of sourceDefs) {
    if (foreignLinks.has(sourceDef.link)) {
      sources.push({ ...sourceDef, status: 'conflict', reason: 'foreign skill link is preserved' });
      warnings.push(`cannot link Codex ${sourceDef.name} skills: foreign skill link is preserved`);
      continue;
    }
    if (!(await isDirectory(sourceDef.source))) {
      changed = (await removeManagedLink(sourceDef.link)) || changed;
      sources.push({ ...sourceDef, status: 'missing', reason: 'source directory does not exist' });
      continue;
    }

    const sourceReal = await realPathOrNull(sourceDef.source);
    if (sourceReal && skillsDirReal && isSameOrInside(sourceReal, skillsDirReal)) {
      sources.push({ ...sourceDef, status: 'skipped', reason: 'source would create a scan cycle' });
      continue;
    }

    const builtInRelative = currentRealRoot && sourceReal && builtInRelativeTarget(sourceDef.name, sourceReal, currentRealRoot);
    let linkTarget = sourceDef.source;
    if (builtInRelative && storage && currentRoot) {
      builtInBridge ??= await ensureBuiltInBridge(storage.userDataDir, currentRoot);
      linkTarget = path.join(builtInBridge, builtInRelative);
      if (await realPathOrNull(linkTarget) !== sourceReal) {
        throw new Error(`Cannot prepare Codex managed Skill ${sourceDef.name}: built-in bridge target changed`);
      }
    }
    const result = await ensureDirectoryLink(sourceDef.link, linkTarget, { exactTarget: Boolean(builtInRelative) });
    changed = changed || result.changed;
    sources.push({ ...sourceDef, status: result.status, reason: result.reason });
    if (result.status === 'conflict' || result.status === 'error') {
      warnings.push(
        `cannot link Codex ${sourceDef.name} skills from ${sourceDef.source}: ${result.reason ?? result.status}`,
      );
    }
  }

  // All callers share the same success contract: a verified managed Skill must
  // have its current entry. User compatibility roots retain warning semantics.
  const failedManagedSource = sources.find(
    (source) => source.name.startsWith('aibert-') && !['linked', 'kept'].includes(source.status),
  );
  if (failedManagedSource) {
    throw new Error(
      `Cannot prepare Codex managed Skill ${failedManagedSource.name}: ${failedManagedSource.reason ?? failedManagedSource.status}`,
    );
  }

  return {
    codexHome: paths.codexHome,
    skillsDir: paths.skillsDir,
    changed,
    sources,
    warnings,
  };
}
