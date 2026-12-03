import { promises as fs } from 'node:fs';
import * as path from 'node:path';

import { isTeammateProjectPath } from '@aibert/maker-shared/teammate-project';

import { PROJECT_METADATA_DIR } from '../../shared/projectAutomationPaths.js';
import { createLogger } from '../logger.js';

const log = createLogger('project-metadata-migration');
export const LEGACY_PROJECT_METADATA_DIR = '.cindy';
const LEGACY_DIRS = [LEGACY_PROJECT_METADATA_DIR, '.xdmaker'];
const SHARED_PROJECT_ENTRIES = new Set(['automations', 'project-knowledge']);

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
    await fs.link(source, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    // A process may have stopped between linking the file and removing its original name.
    const existing = await lstatIfPresent(target);
    if (!existing?.isFile() || existing.ino !== sourceStat.ino || existing.dev !== sourceStat.dev) return false;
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
      if (teammate) {
        if (!await mergeEntry(source, target)) complete = false;
        continue;
      }
      // Ordinary projects can use dot-directories for their own files. Only move app metadata.
      const entries = (await fs.readdir(source)).filter((entry) => SHARED_PROJECT_ENTRIES.has(entry));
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
        && !await mergeEntry(path.join(memory, '.cindy-memory-migration-v1.json'), path.join(memory, '.aibert-memory-migration-v1.json'))) {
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
