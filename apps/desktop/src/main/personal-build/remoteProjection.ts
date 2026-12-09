import type { RemoteResource, RemoteActionDescriptor } from '@aibert/device-link';
import {
  parseCindyMakeBuildDiagnostic,
  parseCindyMakeBuildOutput,
} from '../../shared/aibertMakeBuildDiagnostic.js';
import type { MakeDoctorReport } from '../../shared/aibertMakeDoctor.js';
import type { AIbertMakeContributionState } from '../../shared/aibertMakeContribution.js';
import type {
  AIbertMakeCompletionMeta,
  AIbertMakePersonalBuildState,
} from '../../shared/aibertMakeSession.js';
import type {
  AIbertMakeRemoteError,
  AIbertMakeRemoteSync,
} from '../../shared/aibertMakePersonalRemote.js';
import type { AIbertMakeSyncState } from '../../shared/aibertMakeSync.js';

export const MAKE_REMOTE_COLLECTION = 'aibert-make';
export const makeRemoteRef = (sessionId: string) => ({
  collectionId: MAKE_REMOTE_COLLECTION,
  kind: 'session',
  id: sessionId,
});
export interface MakeRemoteSnapshot {
  sessionId: string;
  revision: string;
  busy: boolean;
  preparation?: MakeDoctorReport;
  completion?: { id: string; meta: AIbertMakeCompletionMeta };
  sharedBuild?: AIbertMakePersonalBuildState;
  recoverable: boolean;
  sourceMergePending?: boolean;
  personal?: MakeRemotePersonalSnapshot;
}

export interface MakeRemotePersonalSnapshot {
  remote?: { sync?: AIbertMakeRemoteSync; error?: AIbertMakeRemoteError };
  /** The single local Sync pipeline, projected separately from GitHub storage status. */
  personalSync?: AIbertMakeSyncState;
  contributions?: readonly MakeRemoteContributionSnapshot[];
}

export interface MakeRemoteContributionSnapshot {
  number: number;
  state?: AIbertMakeContributionState;
}
type Translate = (key: string, values?: Record<string, string>) => string;

/** Portable projection of Main-owned facts. Only scrubbed, bounded process excerpts may leave the host. */
export function projectMakeRemoteCard(source: MakeRemoteSnapshot, t: Translate): RemoteResource {
  let title = t('aibertMake.history.lifecycle.running');
  let description = '';
  let blocked = false;
  let busy = source.busy;
  let failed = false;
  const details: string[] = [];
  const links: RemoteResource['links'] = [
    { rel: 'conversation', target: { kind: 'session', sessionId: source.sessionId } },
  ];
  const actions: RemoteActionDescriptor[] = [];
  const action = (id: string, key: string, disabled = false) =>
    actions.push({ id, label: t(key), disabled });
  const prep = source.preparation;
  if (
    prep &&
    prep.status !== 'completed' &&
    !(prep.status === 'running' && prep.task?.phase === 'completed')
  ) {
    blocked = true;
    busy = prep.status === 'running';
    failed = prep.status === 'failed';
    title = t(
      busy
        ? 'aibertMake.code.phases.' + (prep.task?.phase ?? 'waiting')
        : failed
          ? 'aibertMake.code.preparationFailed'
          : 'aibertMake.prepare.cancelled',
    );
    description = t(busy ? 'aibertMake.code.inputLocked.hint' : 'aibertMake.code.inputLocked.retry');
    for (const check of prep.checks) {
      if (['passed', 'pending'].includes(check.status)) continue;
      let detail =
        t('aibertMakeDoctor.checks.' + check.id) +
        ': ' +
        t('aibertMakeDoctor.checkStatus.' + check.status);
      if (check.progress?.percent != null && Number.isFinite(check.progress.percent))
        detail += ' ' + Math.round(check.progress.percent) + '%';
      details.push(detail);
      if (check.reason === 'timeout') details.push(t('aibertMakeDoctor.timeout'));
      else if (
        check.reason &&
        ['downloadFailed', 'checksum', 'installFailed'].includes(check.reason)
      )
        details.push(t('aibertMake.prepare.errors.' + check.reason));
    }
    const progress = prep.task?.dependencies;
    if (progress)
      details.push(
        t(
          'aibertMake.code.dependencyProgress',
          Object.fromEntries(
            ['resolved', 'reused', 'downloaded', 'added'].map((key) => [
              key,
              String(progress[key as keyof typeof progress] ?? 0),
            ]),
          ),
        ),
      );
    if (prep.source?.error) details.push(t('aibertMake.source.errors.' + prep.source.error));
    action(
      `prepare:${prep.runId}:${busy ? 'stop' : 'retry'}`,
      busy ? 'aibertMake.history.stop' : 'aibertMake.history.actions.retry-prepare',
    );
  } else if (!source.busy && source.completion && !source.completion.meta.continuedAt) {
    blocked = true;
    const { id, meta } = source.completion;
    const testStatus = meta.test?.status ?? 'waiting';
    const shared = source.sharedBuild;
    const personal =
      shared?.buildId === meta.personal?.buildId &&
      meta.personal &&
      ['ready', 'failed'].includes(meta.personal.status)
        ? {
            ...meta.personal,
            mergeSessionId: meta.personal.mergeSessionId ?? shared?.mergeSessionId,
          }
        : (shared ?? meta.personal);
    const building =
      !!personal &&
      ['waiting', 'syncing', 'checking', 'merging', 'packaging', 'publishing'].includes(
        personal.status,
      );
    const starting = testStatus === 'starting';
    const buildMode =
      !starting &&
      ((!!shared && (building || meta.lastAction !== 'test')) ||
        (meta.lastAction ?? (meta.personal ? 'build' : 'test')) === 'build');
    if (buildMode && building && !personal?.stopping) {
      const outputLine = parseCindyMakeBuildOutput(personal?.outputLine);
      if (outputLine) details.push(outputLine);
    }
    busy = buildMode ? building : starting;
    const error =
      starting || building
        ? undefined
        : ((buildMode ? personal?.error : meta.test?.error) ??
          (!meta.commit ? 'unavailable' : undefined));
    failed = !!error;
    title = t(
      buildMode && personal
        ? personal.stopping
          ? 'aibertMake.history.stopping'
          : personal.status === 'merging' && personal.mergeStep
            ? 'aibertMake.personal.mergeStep.' + personal.mergeStep
            : personal.status === 'waiting' && personal.preparationStep
              ? 'aibertMake.personal.preparationStep.' + personal.preparationStep
              : personal.status === 'checking' && personal.checkStep
                ? 'aibertMake.personal.checkStep.' + personal.checkStep
                : 'aibertMake.personal.status.' + personal.status
        : 'aibertMake.test.status.' + testStatus,
    );
    description = t(
      buildMode && building
        ? 'aibertMake.personal.description'
        : buildMode && personal?.status === 'ready'
          ? 'aibertMake.versions.readyHint'
          : starting
            ? 'aibertMake.test.startingHint'
            : testStatus === 'ready'
              ? 'aibertMake.test.readyHint'
              : 'aibertMake.test.description',
    );
    if (!buildMode && (starting || (meta.test?.step && meta.test.error)))
      details.push(
        t(starting ? 'aibertMake.test.currentStep' : 'aibertMake.test.failedStep', {
          step: t('aibertMake.test.steps.' + (meta.test?.step ?? 'waiting')),
        }),
      );
    if (error)
      details.push(
        t((buildMode ? 'aibertMake.personal.errors.' : 'aibertMake.test.errors.') + error),
      );
    if (buildMode && personal?.status === 'failed') {
      const diagnostic = parseCindyMakeBuildDiagnostic(personal.diagnostic);
      if (diagnostic && diagnostic.kind !== 'process')
        details.push(t('aibertMake.personal.diagnostic.' + diagnostic.kind));
      if (diagnostic?.exitCode !== undefined)
        details.push(
          t('aibertMake.personal.diagnostic.exitCode', { code: String(diagnostic.exitCode) }),
        );
      if (diagnostic?.message) details.push(diagnostic.message);
      if (!diagnostic && ['buildFailed', 'checksFailed'].includes(error ?? ''))
        details.push(t('aibertMake.personal.diagnostic.unavailable'));
    }
    if (buildMode && personal?.logs?.length)
      details.push(
        t('aibertMake.personal.buildLog.title') +
          ': ' +
          personal.logs
            .slice(-8)
            .map((entry) => t('aibertMake.personal.buildLog.steps.' + entry.step))
            .join(' · '),
      );
    action(`test:${id}:continue`, 'aibertMake.test.continue', starting || building);
    action(
      `test:${id}:start`,
      testStatus === 'ready' ? 'aibertMake.test.started' : 'aibertMake.test.start',
      starting || building || testStatus === 'ready' || !meta.commit,
    );
    action(
      `test:${id}:build`,
      'aibertMake.personal.generate',
      starting || building || !meta.commit || source.sourceMergePending,
    );
    if (building && personal?.buildId)
      actions.push({
        id: `build:${personal.buildId}:stop`,
        label: t(personal.stopping ? 'aibertMake.history.stopping' : 'aibertMake.history.stop'),
        disabled: !!personal.stopping,
        tone: 'destructive',
        confirmation: {
          title: t('aibertMake.history.stopConfirm.title'),
          body: t('aibertMake.history.stopConfirm.description'),
          confirmLabel: t('aibertMake.history.stop'),
        },
      });
  } else if (!source.busy && source.recoverable) {
    title = t('aibertMake.test.title');
    action(`resume:${source.revision}:start`, 'aibertMake.test.start');
    action(
      `resume:${source.revision}:build`,
      'aibertMake.personal.generate',
      source.sourceMergePending,
    );
  }
  const personalDetails: string[] = [];
  if (source.personal?.remote?.sync)
    personalDetails.push(t('aibertMake.storage.status.' + source.personal.remote.sync));
  if (source.personal?.remote?.error)
    personalDetails.push(t('aibertMake.storage.errors.' + source.personal.remote.error));
  const personalSync = source.personal?.personalSync;
  if (personalSync?.running && personalSync.step)
    personalDetails.push(t('aibertMake.sync.step.' + personalSync.step));
  const waiting = personalSync?.waiting;
  if (waiting) {
    const waitingKey = waiting.abandoning
      ? 'aibertMake.sync.waiting.abandoning'
      : waiting.reason === 'working'
        ? 'aibertMake.sync.waiting.working.' + waiting.kind
        : waiting.reason === 'interrupted'
          ? 'aibertMake.sync.waiting.interrupted.' + (waiting.sessionId ? 'task' : 'start')
          : 'aibertMake.sync.waiting.' + waiting.reason;
    personalDetails.push(t(waitingKey, { count: String(waiting.missing ?? 0) }));
  }
  const done = personalSync?.done;
  if (done && !done.generateFirst) {
    personalDetails.push(
      !done.ref
        ? t('aibertMake.sync.doneCurrent')
        : done.ref === 'main'
          ? t('aibertMake.sync.doneDevelopment')
          : t('aibertMake.sync.done', { ref: done.ref }),
    );
  }
  if (done?.generateFirst)
    personalDetails.push(t('aibertMake.sync.generateFirst', { ref: done.generateFirst }));
  if (done?.ahead) personalDetails.push(t('aibertMake.sync.ahead'));
  if (done?.buildFirst) personalDetails.push(t('aibertMake.sync.buildFirst'));
  if (done?.uploadAfterBuild && !done.buildFirst)
    personalDetails.push(t('aibertMake.sync.uploadAfterBuild'));
  if (done?.held && !done.ahead) personalDetails.push(t('aibertMake.sync.held', { ref: done.held }));
  if (personalSync?.error) personalDetails.push(t('aibertMake.sync.errors.' + personalSync.error));
  for (const contribution of source.personal?.contributions ?? []) {
    personalDetails.push(
      t('aibertMake.contribution.state.' + (contribution.state ?? 'submitted'), {
        number: String(contribution.number),
      }),
    );
  }
  if (personalDetails.length)
    description = [description, ...personalDetails].filter(Boolean).join('\n\n');
  const hasWorkflow = blocked || (!source.busy && source.recoverable);
  if (!hasWorkflow && personalDetails.length && !source.busy) title = t('aibertMake.title');
  const fallbackMarkdown = [title, description, ...details].filter(Boolean).join('\n\n');
  return {
    ref: makeRemoteRef(source.sessionId),
    revision: source.revision,
    display: {
      title,
      subtitle: description,
      status: { label: title, tone: failed ? 'critical' : busy ? 'warning' : 'neutral' },
    },
    links,
    blocks:
      hasWorkflow
        ? [
            {
              id: 'workflow',
              primitive: 'session-controls',
              fallbackMarkdown,
              data: { input: blocked ? 'blocked' : 'available', busy },
            },
          ]
        : personalDetails.length
          ? [{ id: 'personal-status', primitive: 'markdown', fallbackMarkdown }]
          : [],
    actions,
  };
}
