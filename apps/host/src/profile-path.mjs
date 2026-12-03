import { readHostEnv } from './operator-env.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { hostReleaseRegion } from './runtime-layout.mjs';

const DB_FILE_PREFIX = 'aibert';
const PREVIOUS_DB_FILE_PREFIX = 'cindy';
const DB_FILE_PREFIXES = [DB_FILE_PREFIX, PREVIOUS_DB_FILE_PREFIX];

/**
 * The Host's edition. A release is built for one (scripts/build.mjs --region) and answers that; a
 * AIBERT_HOST_REGION naming the other edition refuses to start rather than being ignored. From source
 * AIBERT_HOST_REGION chooses, global when unset, for development only. The account's realm is separate:
 * it only picks the sign-in and service endpoints.
 */
export function resolveHostRegion(raw = readHostEnv('REGION'), release = hostReleaseRegion()) {
  const requested = raw === undefined || raw === null || raw === '' ? null : raw;
  if (requested !== null && requested !== 'cn' && requested !== 'global') {
    throw new Error(`AIBERT_HOST_REGION must be "cn" or "global"; received ${JSON.stringify(raw)}`);
  }
  if (release === null) return requested ?? 'global';
  if (requested !== null && requested !== release) {
    throw new Error(`HOST_REGION_MISMATCH: this AIbert Host release is the ${release} edition, but AIBERT_HOST_REGION is ${requested}. `
      + `Install the ${requested} release, or remove AIBERT_HOST_REGION (a release does not need it).`);
  }
  return release;
}

/** Source and installed Hosts default to an independent profile. Existing
 * isolated previews keep their explicit AIBERT_HOST_DATA_DIR / XDT_USER_DATA_DIR.
 * Reading Desktop data is always an explicit operator decision. */
export function resolveHostDataDir(options = {}) {
  const env = options.env ?? process.env;
  const explicit = readHostEnv('DATA_DIR', env)?.trim() || env.XDT_USER_DATA_DIR?.trim();
  if (explicit) return path.resolve(explicit);
  const appData = resolveHostAppDataDir(options);
  const region = resolveHostRegion(readHostEnv('REGION', env));
  const profile = path.join(appData, 'AIbertHost', region);
  const previousProfile = path.join(appData, 'CindyHost', region);
  return !fs.existsSync(profile) && fs.existsSync(previousProfile) ? previousProfile : profile;
}

/**
 * Discover the owner when the caller did not name one.
 *
 * The profile may contain the current or previous Host database name. A profile with exactly
 * one such file has an unambiguous owner. Several accounts are ambiguous, so the
 * host refuses to guess and stays uninitialized until one is supplied.
 */
export function discoverHostOwner(userDataDir) {
  let entries;
  try {
    entries = fs.readdirSync(userDataDir);
  } catch {
    return { ownerId: null, reason: 'profile directory is unreadable' };
  }
  const owners = new Set();
  for (const entry of entries) {
    for (const prefix of DB_FILE_PREFIXES) {
      if (!entry.startsWith(prefix + '-') || !entry.endsWith('.db')) continue;
      const owner = entry.slice(prefix.length + 1, -3);
      if (owner && !owner.includes('.lock')) owners.add(owner);
    }
  }
  if (owners.size === 1) return { ownerId: [...owners][0], reason: null };
  if (owners.size === 0) return { ownerId: null, reason: 'no account database in this profile' };
  return { ownerId: null, reason: `profile has ${owners.size} accounts; name one with AIBERT_HOST_OWNER` };
}

/** Same per-owner database file naming Desktop uses. */
export function ownerDatabasePath(userDataDir, ownerId) {
  if (typeof ownerId !== 'string' || ownerId.length === 0) throw new Error('owner id is required');
  if (ownerId === '.' || ownerId === '..' || /[\\/]/.test(ownerId)) {
    throw new Error('owner id must be a single safe path segment');
  }
  const current = path.join(userDataDir, `${DB_FILE_PREFIX}-${ownerId}.db`);
  const previous = path.join(userDataDir, `${PREVIOUS_DB_FILE_PREFIX}-${ownerId}.db`);
  return !fs.existsSync(current) && fs.existsSync(previous) ? previous : current;
}

/**
 * The OS app-data root the Host shares with the desktop: the Skill mutation locks and the built-in
 * Skill bundle live under the shared application data directory, so both sides must resolve the same directory or their
 * cross-process exclusion silently splits. Electron's app.getPath('appData') does not follow $HOME on
 * macOS (measured 2026-11-17, release table row 25) while os.homedir() does, so a desktop that launches
 * the Host passes its own value in AIBERT_HOST_APP_DATA_DIR and the Host uses it as given; only a Host
 * installed on its own computes it. A value that is not absolute is refused rather than guessed.
 */
export function resolveHostAppDataDir(options = {}) {
  const env = options.env ?? process.env;
  const passed = readHostEnv('APP_DATA_DIR', env);
  if (passed !== undefined && passed !== '') {
    if (!path.isAbsolute(passed)) throw new Error('AIBERT_HOST_APP_DATA_DIR must be an absolute directory');
    if (!options.appDataDir) return passed;
  }
  return options.appDataDir
    ?? env.APPDATA
    ?? (process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support')
      : process.platform === 'win32'
        ? path.join(os.homedir(), 'AppData', 'Roaming')
        : path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')));
}
