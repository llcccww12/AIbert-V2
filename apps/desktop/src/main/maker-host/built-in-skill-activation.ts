import fs from 'node:fs';
import path from 'node:path';
import { canonicalBuiltInSkillName, CINDY_BUILT_IN_SKILL_NAMES, legacyBuiltInSkillName } from '../../shared/builtInSkillIdentity';
const ACTIVE_BUNDLE_LINK = '.active';
const VERSIONS_DIRECTORY = '.versions';
function normalizeForCompare(value: string): string {
  const withoutWindowsNamespace = process.platform === 'win32'
    ? value.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '')
    : value;
  const resolved = path.resolve(withoutWindowsNamespace);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function realPathOrNormalized(value: string): string {
  try { return normalizeForCompare(fs.realpathSync.native(value)); }
  catch { return normalizeForCompare(value); }
}
export function validActiveBundle(value: unknown): value is string {
  return typeof value === 'string' && /^v[1-9][0-9]*-[a-f0-9]{16}-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
}
export function builtInSkillsRoot(userDataDir: string): string {
  return path.join(userDataDir, 'system-skills');
}

/** Profile-independent storage shared by Global, China, dev, and isolated profiles. */
export function sharedBuiltInSkillsRoot(appDataDir: string): string {
  return path.join(appDataDir, 'AIbert', 'shared-system-skills');
}

export function legacySharedBuiltInSkillsRoot(appDataDir: string): string {
  return path.join(appDataDir, 'Cindy', 'shared-system-skills');
}

/** Keep enable/disable intent stable while immutable built-in bundle revisions change. */
export function canonicalBuiltInSkillActivationPath(
  source: string,
  userDataDir: string,
  appDataDir?: string,
): string {
  const name = canonicalBuiltInSkillName(path.basename(source));
  if (!(CINDY_BUILT_IN_SKILL_NAMES as readonly string[]).includes(name)) return source;
  const preferenceName = legacyBuiltInSkillName(name);
  const bundleRoot = path.dirname(source);
  const active = path.basename(bundleRoot) === ACTIVE_BUNDLE_LINK;
  const versionsRoot = path.dirname(bundleRoot);
  if (!active && (
    path.basename(versionsRoot) !== VERSIONS_DIRECTORY || !validActiveBundle(path.basename(bundleRoot))
  )) return source;

  const stableRoot = active ? versionsRoot : path.dirname(versionsRoot);
  const resolvedRoot = realPathOrNormalized(stableRoot);
  if (appDataDir && resolvedRoot === realPathOrNormalized(sharedBuiltInSkillsRoot(appDataDir))) {
    // Keep the existing preference key so upgraded and older releases read the same toggle.
    return path.join(realPathOrNormalized(legacySharedBuiltInSkillsRoot(appDataDir)), preferenceName);
  }
  const managedRoots = [
    builtInSkillsRoot(userDataDir),
    ...(appDataDir ? [legacySharedBuiltInSkillsRoot(appDataDir)] : []),
  ];
  return managedRoots.some((root) => realPathOrNormalized(root) === resolvedRoot)
    ? path.join(stableRoot, preferenceName)
    : source;
}
