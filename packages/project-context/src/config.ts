import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import type { ConfigFile } from './types.js';

const PROJECT_KNOWLEDGE_DIR = 'project-knowledge';
export const CONTEXT_ROOT = '.aibert';
// Compatibility with project knowledge created by older releases.
export const LEGACY_CONTEXT_ROOTS = ['.cindy', '.xdmaker'] as const;
export const CONTEXT_DIR = `${CONTEXT_ROOT}/${PROJECT_KNOWLEDGE_DIR}`;
export const CONFIG_FILENAME = 'config.yaml';
export const MANIFEST_FILENAME = 'manifest.yaml';
export const MODULES_SUBDIR = 'modules';
export const CONCERNS_SUBDIR = 'concerns';
export const LOCK_FILENAME = '.lock';
/**
 * Pre-rendered TOC for session-time injection. Written by init/update/refresh after
 * manifest is updated. Consumers (e.g. apps/desktop) read this file directly instead
 * of dynamically extracting summaries from every .md at session start. Source of
 * truth for module summaries remains the `## 是什么` H2 section of each module .md;
 * this file is a derived artifact, regenerated whenever knowledge changes.
 */
export const TOC_FILENAME = 'TOC.md';

const DEFAULT_CONFIG: ConfigFile = {
  small_diff_threshold: {
    files: 5,
    lines: 200,
  },
  agent: 'claude-code',
  agent_options: {
    timeout: 300,
  },
};

export interface ResolvedPaths {
  repoRoot: string;
  contextDir: string;
  configPath: string;
  manifestPath: string;
  modulesDir: string;
  concernsDir: string;
  lockPath: string;
  tocPath: string;
}

function resolvePaths(repoRoot: string, contextDir: string): ResolvedPaths {
  return {
    repoRoot,
    contextDir,
    configPath: path.join(contextDir, CONFIG_FILENAME),
    manifestPath: path.join(contextDir, MANIFEST_FILENAME),
    modulesDir: path.join(contextDir, MODULES_SUBDIR),
    concernsDir: path.join(contextDir, CONCERNS_SUBDIR),
    lockPath: path.join(contextDir, LOCK_FILENAME),
    tocPath: path.join(contextDir, TOC_FILENAME),
  };
}

/** Legacy knowledge remains readable until a command opens it for writing. */
export function getContextPaths(repoRoot: string, mode: 'read' | 'write'): ResolvedPaths {
  const currentDir = path.join(repoRoot, CONTEXT_DIR);
  const candidates = [CONTEXT_ROOT, ...LEGACY_CONTEXT_ROOTS]
    .map((root) => existingKnowledgeDir(repoRoot, root))
    .filter((dir) => dir !== undefined);

  if (candidates.length > 1) {
    const dirs = candidates.map((dir) => path.relative(repoRoot, dir)).join(', ');
    throw new Error(
      `Project knowledge conflict: ${dirs}. Reconcile these directories into ${CONTEXT_DIR} before retrying.`,
    );
  }

  const source = candidates[0];
  if (mode === 'read') return resolvePaths(repoRoot, source ?? currentDir);

  const paths = resolvePaths(repoRoot, currentDir);
  if (source && source !== currentDir) {
    if (fs.lstatSync(path.join(source, LOCK_FILENAME), { throwIfNoEntry: false })) {
      throw new Error(`Project knowledge is locked at ${path.relative(repoRoot, source)}. Try migrating again after the current write finishes.`);
    }
    fs.mkdirSync(path.dirname(paths.contextDir), { recursive: true });
    try {
      fs.renameSync(source, paths.contextDir);
    } catch (error) {
      const movedConcurrently =
        (error as NodeJS.ErrnoException).code === 'ENOENT' &&
        !fs.lstatSync(source, { throwIfNoEntry: false }) &&
        fs.lstatSync(paths.contextDir, { throwIfNoEntry: false })?.isDirectory();
      if (!movedConcurrently) {
        throw new Error(
          `Could not move project knowledge from ${path.relative(repoRoot, source)} to ${CONTEXT_DIR}: ${(error as Error).message}`,
          { cause: error },
        );
      }
    }
  }
  return paths;
}

export function repairLegacyTocPaths(paths: ResolvedPaths): void {
  if (fs.lstatSync(paths.tocPath, { throwIfNoEntry: false })?.isFile()) {
    const original = fs.readFileSync(paths.tocPath, 'utf8');
    const updated = LEGACY_CONTEXT_ROOTS.reduce(
      (toc, root) => toc.replaceAll(`\`${root}/${PROJECT_KNOWLEDGE_DIR}/`, `\`${CONTEXT_DIR}/`),
      original,
    );
    if (updated !== original) writeContextToc(paths.tocPath, updated);
  }
}

function existingKnowledgeDir(repoRoot: string, rootName: string): string | undefined {
  const root = path.join(repoRoot, rootName);
  const rootStat = fs.lstatSync(root, { throwIfNoEntry: false });
  if (!rootStat) return;
  const dir = path.join(root, PROJECT_KNOWLEDGE_DIR);
  if (!rootStat.isDirectory()) {
    if (rootName === CONTEXT_ROOT || (rootStat.isSymbolicLink() && fs.existsSync(dir))) {
      throw new Error(`Project knowledge requires a real directory at ${rootName}.`);
    }
    return;
  }
  const dirStat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!dirStat) return;
  if (!dirStat.isDirectory()) {
    throw new Error(`Project knowledge requires a real directory at ${path.relative(repoRoot, dir)}.`);
  }
  return dir;
}

export function writeContextToc(tocPath: string, body: string): void {
  fs.mkdirSync(path.dirname(tocPath), { recursive: true });
  const temporary = `${tocPath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, body, { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(temporary, tocPath);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function loadConfig(configPath: string): ConfigFile {
  if (!fs.existsSync(configPath)) {
    return { ...DEFAULT_CONFIG };
  }
  const raw = fs.readFileSync(configPath, 'utf8');
  const parsed = (yaml.load(raw) ?? {}) as Partial<ConfigFile>;
  return mergeConfig(parsed);
}

export function mergeConfig(partial: Partial<ConfigFile>): ConfigFile {
  return {
    module_roots: partial.module_roots,
    ignore: partial.ignore,
    module_ignore: partial.module_ignore,
    small_diff_threshold: {
      ...DEFAULT_CONFIG.small_diff_threshold,
      ...(partial.small_diff_threshold ?? {}),
    },
    agent: partial.agent ?? DEFAULT_CONFIG.agent,
    agent_options: {
      ...DEFAULT_CONFIG.agent_options,
      ...(partial.agent_options ?? {}),
    },
  };
}

export function writeDefaultConfigIfMissing(configPath: string): boolean {
  if (fs.existsSync(configPath)) return false;
  const sample = `# project-context configuration. See the project-context README for the full schema.
#
# module_roots: optional. Defaults to package-manager auto-discovery
#   (pnpm-workspace.yaml / package.json workspaces).
# module_roots:
#   - packages/*
#   - apps/*
#
# ignore: extra patterns on top of .gitignore + builtin defaults.
# ignore:
#   - apps/landing-page
#
small_diff_threshold:
  files: 5
  lines: 200

agent: claude-code
agent_options:
  timeout: 300
`;
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, sample, 'utf8');
  return true;
}
