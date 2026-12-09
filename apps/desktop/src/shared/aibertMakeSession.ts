/**
 * Cindy Make code task identity shared by Main and Renderer.
 *
 * A code task created from the /aibert-make dialog is persisted as
 * `sessions.source = 'aibert-make'`; Main derives everything else from that row
 * (the `cindy_make` MCP server, the per-turn task note, the completion card).
 * Ordinary tasks never carry the marker, even inside the same source checkout.
 */
import type { AIbertMakeBuildDiagnostic } from './aibertMakeBuildDiagnostic.js';

export const AIBERT_MAKE_SESSION_SOURCE = 'aibert-make' as const;

/**
 * Session-scoped `vendorOptions` marker hydrated from the persisted source at
 * every start. Scalar on purpose: queued-item sanitisation keeps only scalars.
 */
export const AIBERT_MAKE_VENDOR_OPTION_KEY = 'aibertMakeSession' as const;

export const AIBERT_MAKE_MCP_SERVER_NAME = 'cindy_make' as const;
export const AIBERT_MAKE_REPORT_COMPLETE_TOOL = 'report_complete' as const;

export function isCindyMakeVendorOptions(
  vendorOptions: Readonly<Record<string, unknown>> | undefined | null,
): boolean {
  return vendorOptions?.[AIBERT_MAKE_VENDOR_OPTION_KEY] === true;
}

/**
 * Persisted on an empty assistant row once the turn that called
 * `report_complete` has ended; Renderer derives the completion card from it.
 * Only code-verified facts: the model no longer supplies a summary.
 */
export interface AIbertMakeCompletionMeta {
  reportedAt: number;
  /** Explicitly returned to editing; this completion must not replace input again. */
  continuedAt?: number;
  test?: AIbertMakeTestState;
  personal?: AIbertMakePersonalBuildState;
  lastAction?: 'test' | 'build';
  /** Changed files in the task workspace; absent when Git could not answer. */
  changedFiles?: number;
  /** Local task commit after completion; older records may contain a file-only base HEAD. */
  commit?: string;
  /** File-content tree, distinct from commit history. */
  tree?: string;
  /** Creation baseline, used to distinguish a completed no-op from a feature waiting for integration. */
  baseTree?: string;
  /** Task branch owning this completed change. */
  branch?: string;
}

export interface AIbertMakeTestState {
  status: 'starting' | 'ready' | 'failed' | 'stopped';
  /** Optional startup detail; older completions retain the broad status. */
  step?: AIbertMakeTestStep;
  error?:
    | 'unavailable'
    | 'changed'
    | 'environment'
    | 'launchFailed'
    | 'timeout'
    | 'interrupted'
    | 'stopFailed';
}

export type AIbertMakeTestStep =
  'waiting' | 'environment' | 'workspace' | 'stopping' | 'dependencies' | 'assets' | 'launching';

export interface AIbertMakePersonalBuildState {
  status:
    | 'waiting'
    | 'syncing'
    | 'checking'
    | 'merging'
    | 'packaging'
    | 'publishing'
    | 'ready'
    | 'failed';
  /** Retained for navigation after the disposable merge workspace is reclaimed. */
  mergeSessionId?: string;
  /** Optional preparation detail; older clients still display waiting. */
  preparationStep?: 'environment' | 'original';
  /** Snapshot of the build preference; later progress updates retain it. */
  syncLatestSource?: boolean;
  /** Native conflict handling and cleanup remain part of the same build. */
  mergeStep?: 'conflicts' | 'cleanup';
  /** Optional detail within checking; old records/clients retain the broad status. */
  checkStep?: 'dependencies' | 'tests' | 'types';
  /** Bounded, structured progress records; raw process output never crosses into the UI. */
  logs?: AIbertMakeBuildLogEntry[];
  /** Latest scrubbed process line for the current stage; replaced, never appended to history. */
  outputLine?: string;
  /** Sanitized failure excerpt; absent on builds made before diagnostic capture was added. */
  diagnostic?: AIbertMakeBuildDiagnostic;
  /** Cancellation is pending until owned processes and disposable outputs are cleaned. */
  stopping?: boolean;
  startedAt?: number;
  /** Verified packaged snapshot, adopted by the personal baseline on success. */
  commit?: string;
  /** File-content tree, distinct from commit history. */
  tree?: string;
  artifactDirectory?: string;
  artifactName?: string;
  sha256?: string;
  /** Complete runnable snapshot, absent on legacy installer-only builds. */
  versionId?: string;
  /** Exact feature operations captured under the source lock for this build. */
  includedFeatures?: Array<{ runId: string; operationId: string }>;
  generatedAt?: number;
  buildId?: string;
  error?:
    | 'unavailable'
    | 'changed'
    | 'environment'
    | 'missingShell'
    | 'sourceSyncFailed'
    | 'checksFailed'
    | 'conflict'
    | 'baselineChanged'
    | 'buildFailed'
    | 'cancelled'
    | 'cleanupFailed'
    | 'interrupted';
}

export type AIbertMakeBuildLogStep =
  | 'environment'
  | 'original'
  | 'syncing'
  | 'merging'
  | 'resolving-conflicts'
  | 'cleaning-merge'
  | 'checking-dependencies'
  | 'checking-tests'
  | 'checking-types'
  | 'packaging'
  | 'publishing'
  | 'ready'
  | 'failed'
  | 'cancelled';

export interface AIbertMakeBuildLogEntry {
  step: AIbertMakeBuildLogStep;
  at: number;
}

const AIBERT_MAKE_BUILD_LOG_STEPS = new Set<AIbertMakeBuildLogStep>([
  'environment',
  'original',
  'syncing',
  'merging',
  'resolving-conflicts',
  'cleaning-merge',
  'checking-dependencies',
  'checking-tests',
  'checking-types',
  'packaging',
  'publishing',
  'ready',
  'failed',
  'cancelled',
]);

/** Validate persisted log entries before they cross the Main/Renderer boundary. */
export function parseCindyMakeBuildLogs(value: unknown): AIbertMakeBuildLogEntry[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const logs = value
    .filter(
      (entry): entry is { step: unknown; at: unknown } => !!entry && typeof entry === 'object',
    )
    .filter(
      (entry): entry is AIbertMakeBuildLogEntry =>
        typeof entry.step === 'string' &&
        AIBERT_MAKE_BUILD_LOG_STEPS.has(entry.step as AIbertMakeBuildLogStep) &&
        typeof entry.at === 'number' &&
        Number.isFinite(entry.at),
    )
    .map((entry) => ({ step: entry.step, at: entry.at }))
    .slice(-80);
  return logs.length ? logs : undefined;
}

/** Add one stable, localizable entry when a build crosses a visible stage. */
export function appendCindyMakeBuildLog(
  previous: AIbertMakePersonalBuildState | undefined,
  next: AIbertMakePersonalBuildState,
  at = Date.now(),
): AIbertMakePersonalBuildState {
  if (
    next.buildId &&
    next.buildId === previous?.buildId &&
    !next.mergeSessionId &&
    previous.mergeSessionId
  )
    next = { ...next, mergeSessionId: previous.mergeSessionId };
  if (
    next.buildId &&
    next.buildId === previous?.buildId &&
    next.syncLatestSource === undefined &&
    previous.syncLatestSource !== undefined
  )
    next = { ...next, syncLatestSource: previous.syncLatestSource };
  const step: AIbertMakeBuildLogStep | undefined =
    next.status === 'waiting'
      ? next.preparationStep
      : next.status === 'merging' && next.mergeStep
        ? next.mergeStep === 'conflicts'
          ? 'resolving-conflicts'
          : 'cleaning-merge'
        : next.status === 'checking'
          ? next.checkStep
            ? (('checking-' + next.checkStep) as AIbertMakeBuildLogStep)
            : 'checking-dependencies'
          : next.status === 'failed'
            ? next.error === 'cancelled'
              ? 'cancelled'
              : 'failed'
            : next.status;
  if (!step) return next;
  const logs = previous?.logs ?? next.logs ?? [];
  if (logs.at(-1)?.step === step) return { ...next, logs };
  return {
    ...next,
    logs: [...logs, { step, at }].slice(-80),
  };
}

/** Only known failure codes may cross from build processes or saved records into UI. */
export function parseCindyMakeBuildError(
  value: unknown,
): NonNullable<AIbertMakePersonalBuildState['error']> {
  switch (value) {
    case 'unavailable':
    case 'changed':
    case 'environment':
    case 'missingShell':
    case 'sourceSyncFailed':
    case 'checksFailed':
    case 'conflict':
    case 'baselineChanged':
    case 'interrupted':
    case 'cancelled':
    case 'cleanupFailed':
      return value;
    default:
      return 'buildFailed';
  }
}

export type AIbertMakeTestAction =
  'start' | 'continue' | 'status' | 'build' | 'open-build' | 'resume-start' | 'resume-build';
