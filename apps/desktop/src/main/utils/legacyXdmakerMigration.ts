import { createHash } from 'node:crypto';
import { constants, createReadStream, promises as fs } from 'node:fs';
import * as path from 'node:path';

import { isTeammateProjectPath } from '@aibert/maker-shared/teammate-project';

import { PROJECT_METADATA_DIR } from '../../shared/projectAutomationPaths.js';
import { createLogger } from '../logger.js';

const log = createLogger('project-metadata-migration');
export const LEGACY_PROJECT_METADATA_DIR = '.cindy';
const LEGACY_DIRS = [LEGACY_PROJECT_METADATA_DIR, '.xdmaker'];
const UNSUPPORTED_HARD_LINK = new Set(['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV']);

interface MigrationResult {
  /** False when stored metadata could not be moved safely. Do not reconcile it as deleted. */
  complete: boolean;
}

const migrating = new Map<string, Promise<MigrationResult>>();

async function lstatIfPresent(file: string) {
  return fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

async function fileDigest(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** Merge only real directories and files. A same-name entry is never replaced. */
async function mergeEntry(source: string, target: string): Promise<boolean> {
  const sourceStat = await lstatIfPresent(source);
  if (!sourceStat) return true;
  if (sourceStat.isDirectory()) {
    await fs.mkdir(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    if (!(await lstatIfPresent(target))?.isDirectory()) return false;
    let complete = true;
    for (const name of await fs.readdir(source)) {
      if (!await mergeEntry(path.join(source, name), path.join(target, name))) complete = false;
    }
    if (complete) await fs.rmdir(source);
    return complete;
  }
  if (!sourceStat.isFile()) return false;
  try {
    await fs.link(source, target).catch((error: NodeJS.ErrnoException) => {
      if (!error.code || !UNSUPPORTED_HARD_LINK.has(error.code)) throw error;
      return fs.copyFile(source, target, constants.COPYFILE_EXCL);
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    // An interrupted migration can leave both names in place after linking or copying.
    const existing = await lstatIfPresent(target);
    if (!existing?.isFile() || existing.size !== sourceStat.size) return false;
    if (sourceStat.ino === 0 || existing.ino !== sourceStat.ino || existing.dev !== sourceStat.dev) {
      const [sourceDigest, targetDigest] = await Promise.all([fileDigest(source), fileDigest(target)]);
      if (sourceDigest !== targetDigest) return false;
    }
  }
  await fs.unlink(source);
  return true;
}

async function migrate(project: string, teammate: boolean): Promise<MigrationResult> {
  const target = path.join(project, PROJECT_METADATA_DIR);
  let complete = true;
  try {
    for (const legacy of LEGACY_DIRS) {
      const source = path.join(project, legacy);
      const info = await lstatIfPresent(source);
      if (info?.isSymbolicLink()) {
        complete = false;
        continue;
      }
      if (!info?.isDirectory()) continue;
      // The project-context CLI owns its knowledge tree and generated links.
      // In a regular project only move automation metadata owned by the app.
      const entries = (await fs.readdir(source)).filter((entry) =>
        entry !== 'project-knowledge' && (teammate || entry === 'automations'),
      );
      if (!entries.length) continue;
      await fs.mkdir(target).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error;
      });
      if (!(await lstatIfPresent(target))?.isDirectory()) {
        complete = false;
        continue;
      }
      for (const entry of entries) {
        if (!await mergeEntry(path.join(source, entry), path.join(target, entry))) complete = false;
      }
      if ((await fs.readdir(source)).length === 0) await fs.rmdir(source);
    }
    if (teammate && (await lstatIfPresent(target))?.isDirectory()) {
      // Pending template copies keep their original relative path below the pending directory.
      const pending = path.join(target, 'template');
      if ((await lstatIfPresent(pending))?.isDirectory()
        && !await mergeEntry(path.join(pending, LEGACY_PROJECT_METADATA_DIR), path.join(pending, PROJECT_METADATA_DIR))) {
        complete = false;
      }
      const memory = path.join(target, 'memory');
      if ((await lstatIfPresent(memory))?.isDirectory()
        && !await mergeEntry(path.join(memory, '.aibert-memory-migration-v1.json'), path.join(memory, '.aibert-memory-migration-v1.json'))) {
        complete = false;
      }
    }
  } catch (error) {
    complete = false;
    log.warn('Project metadata migration failed', { project, error: String(error) });
  }
  if (!complete) log.warn('Project metadata migration left conflicting or unavailable entries in place', { project });
  return { complete };
}

export async function migrateProjectMetadata(
  workingDir: string, teammate = isTeammateProjectPath(workingDir),
): Promise<MigrationResult> {
  if (!workingDir) return { complete: true };
  const project = await fs.realpath(workingDir).catch(() => path.resolve(workingDir));
  const existing = migrating.get(project);
  if (existing) return existing;
  const pending = migrate(project, teammate).finally(() => migrating.delete(project));
  migrating.set(project, pending);
  return pending;
}
