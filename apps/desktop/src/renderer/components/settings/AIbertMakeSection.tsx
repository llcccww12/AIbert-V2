import { useEffect, useId, useRef, useState } from 'react';
import { FolderOpen, RefreshCw, Trash2, Wrench } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Switch } from '@/components/ui/switch';
import { SettingsCard, SettingsPageHeader, SettingsRow } from '@/components/ui/settings-rows';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { Spinner } from '@/components/ui/spinner';
import { Tip } from '@/components/ui/tooltip';
import { MakeDoctorReportCard } from '@/components/chat/AIbertMakeDoctorCard';
import { AIbertMakeSourceDetails } from '@/components/personal-build/AIbertMakeSourceDetails';
import { AIbertMakeVersionSummary } from '@/components/personal-build/AIbertMakeVersionSummary';
import { AIbertMakeCreateDialog } from '@/components/personal-build/AIbertMakeCreateDialog';
import { AIbertMakeDependencyProgress } from '@/components/personal-build/AIbertMakeDependencyProgress';
import { AIbertMakeHistoryPanel } from '@/components/personal-build/AIbertMakeHistoryPanel';
import { AIbertMakeVersionsPanel } from '@/components/personal-build/AIbertMakeVersionsPanel';
import {
  AIbertMakeSyncStatus,
  cindyMakeSyncTaskOptions,
} from '@/components/personal-build/AIbertMakeSync';
import {
  AIbertMakeStorageCard,
  AIbertMakeStorageRow,
  useCindyMakePersonalRemote,
} from '@/components/personal-build/AIbertMakePersonalRemote';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
} from '@/contexts/dataOwnerGeneration';
import type { AIbertMakeMergeState } from '../../../shared/aibertMakeMerge';
import type { AIbertMakeHistoryState } from '../../../shared/aibertMakeHistory';
import type { PersonalVersionsState } from '../../../shared/personalVersions';
import { useCindyMakeState } from '@/lib/aibertMakeState';
import { cancelMakeDoctor, startMakeDoctor } from '@/lib/aibertMakeDoctor';
import { useCindyMakeSettings } from '@/lib/aibertMakeSettings';
import { toast } from '@/lib/toast';
import { extractIpcError } from '@/utils/ipcError';
import type { MakeDoctorReport, MakeSourceStatus } from '../../../shared/aibertMakeDoctor';
import type { AIbertMakeSyncState } from '../../../shared/aibertMakeSync';

const AIBERT_MAKE_SETTINGS_TABS = ['versions', 'environment'] as const;
type AIbertMakeSettingsTab = (typeof AIBERT_MAKE_SETTINGS_TABS)[number];

export function AIbertMakeSection() {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<AIbertMakeSettingsTab>('versions');
  const tabId = useId();
  const { forceManagedTools, setForceManagedTools } = useCindyMakeSettings();
  const [createOpen, setCreateOpen] = useState(false);
  const [report, setReport] = useState<MakeDoctorReport>();
  const makeState = useCindyMakeState();
  const [historyState, setHistoryState] = useState<AIbertMakeHistoryState>();
  const buildRunning =
    !!historyState?.build && !['ready', 'failed'].includes(historyState.build.status);
  const buildRunningRef = useRef(buildRunning);
  buildRunningRef.current = buildRunning;
  const [versionsState, setVersionsState] = useState<PersonalVersionsState>();
  const [dismissedPreparationId, setDismissedPreparationId] = useState<string>();
  const [trackedPreparationId, setTrackedPreparationId] = useState<string>();
  const [checkVersion, setCheckVersion] = useState(0);
  const [runMode, setRunMode] = useState<'check' | 'prepare'>('check');
  const [runVersion, setRunVersion] = useState(0);
  const [sourceRun, setSourceRun] = useState<{
    makeAction: 'prepare-source' | 'clear-source';
    forceManagedTools: boolean;
  }>();
  const sourceStatus = makeState.source;
  const [sourceRunPending, setSourceRunPending] = useState(false);
  const personalRemote = useCindyMakePersonalRemote();
  const [storageOffered, setStorageOffered] = useState(false);
  // Saving needs a prepared personal source; prepare it first, then save once it is ready.
  const [saveAfterPrepare, setSaveAfterPrepare] = useState(false);
  const saveAfterPrepareStarted = useRef(false);
  const remoteState = personalRemote.state;
  const showStorageCard =
    !!remoteState &&
    !remoteState.repository &&
    remoteState.github === 'connected' &&
    !remoteState.running &&
    (remoteState.offerMigration || storageOffered || saveAfterPrepare);
  const { confirm } = useConfirmDialog();
  const operation = makeState.upstreamMerge;
  const merge = operation?.feature ? undefined : operation;
  const mergeActive = !!operation && ['fetching', 'merging', 'checking'].includes(operation.status);
  const mergeBlocked =
    mergeActive ||
    !!operation?.cancellationRequested ||
    (!!operation?.hasWorkspace && operation.status !== 'merged');
  const syncState = makeState.personalSync;
  const [syncPending, setSyncPending] = useState(false);
  const [abandoning, setAbandoning] = useState(false);
  // Giving up the conflict Sync waits for keeps both personal versions as they were.
  const abandonSync = async () => {
    if (abandoning) return;
    const owner = getDataOwnerGeneration();
    const confirmed = await confirm({
      title: t('aibertMake.sync.abandon.title'),
      description: t('aibertMake.sync.abandon.description'),
      confirmText: t('aibertMake.sync.abandon.confirm'),
      cancelText: t('aibertMake.sync.abandon.cancel'),
      confirmVariant: 'destructive',
    });
    if (!confirmed || !isDataOwnerGenerationCurrent(owner)) return;
    setAbandoning(true);
    try {
      await window.electronAPI.aibertMakeSync?.({ action: 'abandon' });
    } catch {
      if (isDataOwnerGenerationCurrent(owner)) toast.error(t('aibertMake.sync.errors.failed'));
    } finally {
      setAbandoning(false);
    }
  };
  const [accepting, setAccepting] = useState(false);
  // Using a result that lost changes is the user's decision; both originals stay backed up.
  const acceptSync = async () => {
    if (accepting) return;
    const owner = getDataOwnerGeneration();
    const confirmed = await confirm({
      title: t('aibertMake.sync.accept.title'),
      description: t('aibertMake.sync.accept.description', {
        count: syncState?.waiting?.missing ?? 0,
      }),
      confirmText: t('aibertMake.sync.accept.confirm'),
      cancelText: t('aibertMake.sync.accept.cancel'),
      confirmVariant: 'destructive',
    });
    if (!confirmed || !isDataOwnerGenerationCurrent(owner)) return;
    setAccepting(true);
    try {
      await window.electronAPI.aibertMakeSync?.({ action: 'accept' });
    } catch {
      if (isDataOwnerGenerationCurrent(owner)) toast.error(t('aibertMake.sync.errors.failed'));
    } finally {
      setAccepting(false);
    }
  };
  const [keeping, setKeeping] = useState<'github' | 'local'>();
  // Keeping one side replaces the other; both stay backed up, so it asks once.
  const keepSide = async (side: 'github' | 'local') => {
    if (keeping) return;
    const owner = getDataOwnerGeneration();
    const confirmed = await confirm({
      title: t(`aibertMake.sync.keep.${side}Title`),
      description: t(`aibertMake.sync.keep.${side}Description`),
      confirmText: t(`aibertMake.sync.keep.${side}`),
      cancelText: t('aibertMake.sync.keep.cancel'),
      confirmVariant: 'destructive',
    });
    if (!confirmed || !isDataOwnerGenerationCurrent(owner)) return;
    setKeeping(side);
    try {
      await window.electronAPI.aibertMakeSync?.({
        action: 'keep',
        side,
        createOptions: cindyMakeSyncTaskOptions(),
      });
    } catch {
      if (isDataOwnerGenerationCurrent(owner)) toast.error(t('aibertMake.sync.errors.failed'));
    } finally {
      setKeeping(undefined);
    }
  };
  const [generating, setGenerating] = useState(false);
  const generatePersonal = async () => {
    if (generating || buildRunningRef.current || !historyState?.canBuild) return;
    const owner = getDataOwnerGeneration();
    setGenerating(true);
    try {
      await window.electronAPI.generateCindyMakePersonal();
    } catch {
      if (isDataOwnerGenerationCurrent(owner)) toast.error(t('aibertMake.history.actionFailed'));
    } finally {
      setGenerating(false);
    }
  };
  const personalVersion = versionsState?.versions.find((version) => version.kind === 'personal');
  const sameCommit = (a?: string, b?: string) =>
    !!a && !!b && (a.startsWith(b) || b.startsWith(a));
  // The source moved since the last generation (a Sync, a retrieved change, an undo), or a
  // computer that never generated has personal changes to use.
  const needsGenerate =
    sourceStatus?.status === 'ready' &&
    !!sourceStatus.commit &&
    !buildRunning &&
    !!historyState?.canBuild &&
    (personalVersion
      ? !!personalVersion.commit && !sameCommit(personalVersion.commit, sourceStatus.commit)
      : !!sourceStatus.baseCommit && !sameCommit(sourceStatus.commit, sourceStatus.baseCommit));
  const syncSubmitting = useRef(false);
  // One Sync for every personal version; conflicts open their task without another prompt.
  const startSync = async () => {
    if (syncSubmitting.current || syncState?.running || buildRunningRef.current) return;
    const owner = getDataOwnerGeneration();
    syncSubmitting.current = true;
    setSyncPending(true);
    try {
      await window.electronAPI.aibertMakeSync?.({
        action: 'sync',
        createOptions: cindyMakeSyncTaskOptions(),
      });
    } catch (error) {
      if (isDataOwnerGenerationCurrent(owner))
        toast.error(
          t(
            extractIpcError(error)?.message?.replace(/^\[PRECONDITION_FAILED\]\s*/, '') === 'busy'
              ? 'aibertMake.sync.errors.busy'
              : 'aibertMake.sync.errors.failed',
          ),
        );
    } finally {
      syncSubmitting.current = false;
      setSyncPending(false);
    }
  };
  useEffect(() => {
    void window.electronAPI.getCindyMakeSourceStatus?.().catch(() => undefined);
  }, []);
  const previousSourceStatus = useRef(sourceStatus?.status);
  useEffect(() => {
    const previous = previousSourceStatus.current;
    previousSourceStatus.current = sourceStatus?.status;
    if (previous === 'preparing' && sourceStatus?.status === 'ready') {
      void window.electronAPI.getCindyMakeSourceStatus?.().catch(() => undefined);
    }
  }, [sourceStatus?.status]);
  useEffect(() => {
    if (sourceStatus?.status !== 'preparing') setSourceRunPending(false);
  }, [sourceStatus]);
  useEffect(() => {
    if (!sourceRun) return;
    const controller = new AbortController();
    startMakeDoctor(
      (sourceReport) => {
        // Progress arrives through the global broadcast. This callback only
        // catches a start that never reached Main (e.g. the IPC itself failed).
        if (sourceReport.status === 'running' || sourceReport.source) return;
        setSourceRunPending(false);
        toast.error(t('aibertMakeDoctor.failed'));
      },
      undefined,
      'aibert-make',
      { ...sourceRun, signal: controller.signal },
    );
    return () => controller.abort();
  }, [sourceRun]);
  useEffect(() => {
    const controller = new AbortController();
    startMakeDoctor(
      setReport,
      undefined,
      runMode === 'check' ? 'aibert-make-doctor' : 'aibert-make',
      {
        forceManagedTools,
        signal: controller.signal,
      },
    );
    return () => controller.abort();
  }, [forceManagedTools, checkVersion, runMode, runVersion]);
  const sourceBusy = sourceRunPending || sourceStatus?.status === 'preparing';
  useEffect(() => {
    if (!saveAfterPrepare) return;
    const status = sourceStatus?.status;
    if (status === 'preparing') saveAfterPrepareStarted.current = true;
    if (status === 'ready' && !sourceRunPending) {
      setSaveAfterPrepare(false);
      void personalRemote.act('save');
    } else if (
      saveAfterPrepareStarted.current &&
      (status === 'failed' || status === 'cancelled')
    )
      setSaveAfterPrepare(false);
  }, [saveAfterPrepare, sourceStatus?.status, sourceRunPending, personalRemote.act]);
  const preparation = makeState.environmentPrepare;
  const check = makeState.environmentCheck;
  useEffect(() => {
    if (
      preparation?.active &&
      (preparation.report.forceManagedTools === true) === forceManagedTools &&
      preparation.report.runId !== dismissedPreparationId
    )
      setTrackedPreparationId(preparation.report.runId);
  }, [
    preparation?.active,
    preparation?.report.runId,
    preparation?.report.forceManagedTools,
    forceManagedTools,
    dismissedPreparationId,
  ]);
  const displayReport =
    preparation &&
    (preparation.active || preparation.report.runId === trackedPreparationId) &&
    (preparation.report.forceManagedTools === true) === forceManagedTools &&
    preparation.report.runId !== dismissedPreparationId
      ? preparation.report
      : check && (check.report.forceManagedTools === true) === forceManagedTools
        ? check.report
        : report;

  return (
    <div className="flex flex-col gap-6">
      <SettingsPageHeader
        title={<><Wrench size={17} aria-hidden="true" />{t('settings.aibertMake.title')}</>}
        description={t(
          activeTab === 'versions'
            ? 'aibertMake.overview.description'
            : 'settings.aibertMake.description',
        )}
      />
      {/* 页面标题以下的内容间距 16px（gap-4）；原 18px 按 2026-11-22 写死值裁决收到刻度。 */}
      <div className="flex flex-col gap-4">
        {createOpen && <AIbertMakeCreateDialog onOpenChange={setCreateOpen} />}
        {/* 胶囊式标签就是分段控件（DESIGN.md §4 Tabs）；键盘和 tab 语义由 SegmentedControl 提供。 */}
        <SegmentedControl
          data-settings-search-action="Switch between the AIbert Make versions and environment pages"
          role="tablist"
          aria-label={t('settings.aibertMake.title')}
          className="self-start"
          value={activeTab}
          onValueChange={setActiveTab}
          options={AIBERT_MAKE_SETTINGS_TABS.map((tab) => ({
            value: tab,
            label: t('settings.aibertMake.tabs.' + tab),
            id: tabId + '-' + tab + '-tab',
            'aria-controls': tabId + '-' + tab + '-panel',
          }))}
        />

        {/* Keep both panels mounted so tab navigation preserves checks and local UI state. */}
        <div
          role="tabpanel"
          id={tabId + '-environment-panel'}
          aria-labelledby={tabId + '-environment-tab'}
          hidden={activeTab !== 'environment'}
        >
          <div className="flex flex-col gap-4">
            {import.meta.env.DEV && (
              <SettingsCard>
                <SettingsRow
                  title={t('settings.aibertMake.forceManaged.title')}
                  hint={
                    <span className="flex flex-col gap-2">
                      <span>{t('settings.aibertMake.forceManaged.description')}</span>
                      {forceManagedTools ? (
                        <span>{t('settings.aibertMake.forceManaged.enabledHint')}</span>
                      ) : null}
                    </span>
                  }
                  trailing={
                    <Switch
                      checked={forceManagedTools}
                      onCheckedChange={(checked) => {
                        // Toggling the developer switch is a diagnostic recheck. Never
                        // let it restart an in-progress preparation run implicitly.
                        setRunMode('check');
                        setTrackedPreparationId(undefined);
                        setForceManagedTools(checked);
                      }}
                      aria-label={t('settings.aibertMake.forceManaged.ariaLabel')}
                    />
                  }
                />
              </SettingsCard>
            )}

            {displayReport ? (
              <MakeDoctorReportCard
                report={displayReport}
                showSource={false}
                showSteps={false}
                alwaysAllowRecheck
                onPrepare={() => {
                  setDismissedPreparationId(undefined);
                  setRunMode('prepare');
                  setRunVersion((version) => version + 1);
                }}
                onOpenToolsDir={() => {
                  void window.electronAPI
                    .openCindyMakeToolsDir()
                    .then((result) => {
                      if (!result.success) toast.error(t('aibertMakeDoctor.failed'));
                    })
                    .catch(() => toast.error(t('aibertMakeDoctor.failed')));
                }}
                onStop={() => {
                  void cancelMakeDoctor(displayReport.runId, displayReport.mode).catch(() =>
                    toast.error(t('aibertMakeDoctor.failed')),
                  );
                }}
                onRecheck={() => {
                  setDismissedPreparationId(preparation?.report.runId);
                  setTrackedPreparationId(undefined);
                  setRunMode('check');
                  setCheckVersion((version) => version + 1);
                }}
              />
            ) : (
              <div className="flex items-center gap-2 text-13 text-[var(--settings-section-desc)]">
                <Spinner size={15} />
                {t('settings.aibertMake.checking')}
              </div>
            )}
          </div>
        </div>
        <div
          role="tabpanel"
          id={tabId + '-versions-panel'}
          aria-labelledby={tabId + '-versions-tab'}
          hidden={activeTab !== 'versions'}
        >
          <div className="flex flex-col gap-4">
            <Button className="self-start" onClick={() => setCreateOpen(true)}>
              {t('settings.aibertMake.create.title')}
            </Button>
            {showStorageCard && remoteState && (
              <AIbertMakeStorageCard
                state={remoteState}
                pending={personalRemote.pending}
                preparing={saveAfterPrepare}
                onSave={() => {
                  setStorageOffered(false);
                  if (sourceStatus?.status === 'ready') {
                    void personalRemote.act('save');
                    return;
                  }
                  if (sourceBusy) return;
                  saveAfterPrepareStarted.current = false;
                  setSaveAfterPrepare(true);
                  setSourceRunPending(true);
                  setSourceRun({ makeAction: 'prepare-source', forceManagedTools });
                }}
                onKeepLocal={() => {
                  setStorageOffered(false);
                  void personalRemote.act('keep-local');
                }}
              />
            )}
            <AIbertMakeVersionsPanel
              active={activeTab === 'versions'}
              busy={historyState?.activeWork ?? historyState?.busy}
              buildRunning={buildRunning}
              onState={setVersionsState}
              refreshKey={
                historyState?.build?.status === 'ready'
                  ? String(
                      historyState.build.generatedAt ??
                        historyState.build.versionId ??
                        historyState.build.commit,
                    )
                  : undefined
              }
            >
              <AIbertMakeSourceStatusCard
                status={sourceStatus}
                changes={
                  historyState?.items.filter((item) =>
                    ['integrated', 'changed'].includes(item.integration),
                  ).length
                }
                preparing={sourceBusy}
                merge={merge}
                mergeBlocked={mergeBlocked}
                buildRunning={buildRunning}
                updating={mergeActive && !!merge}
                sync={syncState}
                syncing={syncPending || !!syncState?.running}
                onSync={() => void startSync()}
                onAbandon={() => void abandonSync()}
                abandoning={abandoning}
                onAccept={() => void acceptSync()}
                accepting={accepting}
                needsGenerate={needsGenerate}
                onGenerate={() => void generatePersonal()}
                generating={generating}
                onKeep={(side) => void keepSide(side)}
                keeping={keeping}
                onResume={() => void startSync()}
                onPrepare={() => {
                  if (!sourceStatus || sourceBusy || sourceStatus.status === 'ready') return;
                  setSourceRunPending(true);
                  setSourceRun({ makeAction: 'prepare-source', forceManagedTools });
                }}
                onStop={() => {
                  void Promise.resolve(window.electronAPI.cancelCindyMakeSource?.())
                    .then((result) => {
                      if (result && !result.success) setSourceRunPending(false);
                    })
                    .catch(() => toast.error(t('aibertMakeDoctor.failed')));
                }}
                onClear={async () => {
                  if (!sourceStatus || sourceBusy || mergeBlocked) return;
                  const confirmed = await confirm({
                    title: t('settings.aibertMake.source.resetConfirm.title'),
                    description: t('settings.aibertMake.source.resetConfirm.description'),
                    confirmText: t('settings.aibertMake.source.resetConfirm.confirm'),
                    cancelText: t('settings.aibertMake.source.resetConfirm.cancel'),
                    confirmVariant: 'destructive',
                  });
                  if (!confirmed) return;
                  setSourceRunPending(true);
                  setSourceRun({ makeAction: 'clear-source', forceManagedTools });
                }}
              />
              <AIbertMakeStorageRow
                state={remoteState}
                pending={personalRemote.pending}
                act={personalRemote.act}
                onOffer={() => setStorageOffered(true)}
              />
            </AIbertMakeVersionsPanel>
            <AIbertMakeHistoryPanel
              active={activeTab === 'versions'}
              hasPersonalVersion={!!personalVersion}
              canGenerate={!!personalVersion || needsGenerate}
              onState={setHistoryState}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function AIbertMakeSourceStatusCard({
  status,
  changes,
  preparing = false,
  onPrepare,
  onStop,
  onClear,
  merge,
  mergeBlocked = false,
  buildRunning = false,
  updating = false,
  sync,
  syncing = false,
  onSync,
  onAbandon,
  abandoning = false,
  onAccept,
  accepting = false,
  needsGenerate = false,
  onGenerate,
  generating = false,
  onKeep,
  keeping,
  onResume,
}: {
  status?: MakeSourceStatus;
  /** This computer's changes included in the personal version, from the history. */
  changes?: number;
  preparing?: boolean;
  onPrepare?: () => void;
  onStop?: () => void;
  onClear?: () => void | Promise<void>;
  merge?: AIbertMakeMergeState;
  mergeBlocked?: boolean;
  buildRunning?: boolean;
  updating?: boolean;
  sync?: AIbertMakeSyncState;
  /** A Sync request is pending or running. */
  syncing?: boolean;
  onSync?: () => void;
  onAbandon?: () => void;
  abandoning?: boolean;
  onAccept?: () => void;
  accepting?: boolean;
  needsGenerate?: boolean;
  onGenerate?: () => void;
  generating?: boolean;
  onKeep?: (side: 'github' | 'local') => void;
  keeping?: 'github' | 'local';
  onResume?: () => void;
}) {
  const { t } = useTranslation();
  const displayStatus = preparing ? 'preparing' : status?.status;
  // A click is pending before Main publishes the new run. Never reuse the last
  // run's phase, counters or error in that window.
  const activeStatus = preparing && status?.status === 'preparing' ? status : undefined;
  // A retained source operation is shown and handled by Sync's line below the summary.
  const pendingMerge =
    !!merge && merge.status !== 'merged' && merge.status !== 'cancelled' && !!merge.hasWorkspace;
  const statusClass = updating
    ? 'text-[var(--text-secondary)]'
    : displayStatus === 'ready'
      ? 'text-[var(--status-success)]'
      : displayStatus === 'failed'
        ? 'text-[var(--error-fg)]'
        : 'text-[var(--text-secondary)]';
  const openSourceDir = () => {
    void Promise.resolve(window.electronAPI.openCindyMakeSourceDir?.())
      .then((result) => {
        if (!result) return;
        if (!result.success) toast.error(t('aibertMakeDoctor.failed'));
      })
      .catch(() => toast.error(t('aibertMakeDoctor.failed')));
  };
  return (
    <section
      className="min-w-0 text-14 text-[var(--text-primary)]"
      aria-label={t('settings.aibertMake.source.title')}
    >
      <h4 className="sr-only">{t('aibertMake.overview.personalCode')}</h4>
      <p className="sr-only">{t('settings.aibertMake.source.description')}</p>
      <div className="space-y-3 px-4 pb-4 pt-1">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-[1_1_320px]">
            {status &&
              (status.branch || status.commit || status.status === 'ready') &&
              !preparing && (
                <AIbertMakeVersionSummary
                  source={status}
                  latestVersion={status.latestVersion}
                  changes={changes}
                  showComparison={!updating && !pendingMerge && status.status === 'ready'}
                />
              )}
            {status?.status === 'ready' && !preparing && (
              <div className="mt-2">
                <AIbertMakeSyncStatus
                  state={sync}
                  onAbandon={onAbandon}
                  abandoning={abandoning}
                  onAccept={onAccept}
                  accepting={accepting}
                  needsGenerate={needsGenerate && !sync?.waiting && !sync?.running}
                  onGenerate={onGenerate}
                  generating={generating}
                  onKeep={onKeep}
                  keeping={keeping}
                  onResume={onResume}
                  resuming={syncing}
                />
              </div>
            )}
          </div>
          <div className="ml-auto flex flex-wrap justify-end gap-2">
            {status?.status === 'ready' && onSync && (
              <Tip
                text={t(
                  buildRunning
                    ? 'aibertMake.sync.buildingHint'
                    : sync?.waiting
                      ? 'aibertMake.sync.waitingHint'
                      : 'aibertMake.sync.hint',
                )}
              >
                <Button
                  variant="secondary"
                  className="gap-2"
                  disabled={preparing || updating || buildRunning || syncing || !!sync?.waiting}
                  loading={syncing}
                  onClick={onSync}
                >
                  {!syncing && <RefreshCw size={14} aria-hidden />}
                  <span className="relative top-px">{t('aibertMake.sync.action')}</span>
                </Button>
              </Tip>
            )}
          </div>
        </div>
        {status && (
          <details className="border-t border-[var(--border-default)] pt-1">
            <summary className="min-h-8 cursor-pointer py-2 text-12 text-[var(--text-secondary)]">
              {t('aibertMake.summary.technical')}
            </summary>
            <div className="space-y-3 pb-1 pt-2">
              {(status.branch || status.commit || status.status === 'ready') && !preparing && (
                <AIbertMakeSourceDetails
                  source={status}
                  latestVersion={status.latestVersion}
                  showComparison={!updating && !pendingMerge && status.status === 'ready'}
                  announce={false}
                />
              )}
              <div className="space-y-1">
                <p className="text-12 text-[var(--text-secondary)]">
                  {t('settings.aibertMake.source.path')}
                </p>
                <div className="flex items-center gap-3">
                  <p className="min-w-0 flex-1 break-all font-mono text-12 text-[var(--text-secondary)]">
                    {status.path}
                  </p>
                  <div className="ml-auto flex shrink-0 items-center gap-1">
                    {status && status.status !== 'missing' && (
                      <Tip text={t('settings.aibertMake.source.openDir')}>
                        <Button
                          variant="secondary"
                          className="w-8 border-transparent bg-transparent px-0 text-[var(--text-tertiary)]"
                          aria-label={t('settings.aibertMake.source.openDir')}
                          onClick={openSourceDir}
                        >
                          <FolderOpen size={14} aria-hidden />
                        </Button>
                      </Tip>
                    )}
                    {onClear && status && !preparing && status.status !== 'missing' && (
                      <Tip text={t('settings.aibertMake.source.reset')}>
                        {/* Clearing deletes the managed checkout, its worktrees and unpackaged
                            changes (main/personal-build/sourcePreparation.ts clearOnly), so it is
                            destructive (DESIGN.md §4 Destructive actions, C-07).
                            The shared danger tone has no outline; keep the secondary outline
                            here so it pairs with the folder button beside it. */}
                        <Button
                          data-settings-search-action="Deletes the managed AIbert Make source checkout after confirmation"
                          variant="secondary"
                          tone="danger"
                          onClick={() => void onClear()}
                          disabled={mergeBlocked}
                          aria-label={t('settings.aibertMake.source.reset')}
                          className="w-8 px-0 [--button-face-border:var(--border-default)]"
                        >
                          <Trash2 size={14} aria-hidden />
                        </Button>
                      </Tip>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </details>
        )}
        {activeStatus?.progress?.message && (
          <p className="break-all font-mono text-11 text-[var(--text-tertiary)]">
            {activeStatus.progress.message}
          </p>
        )}
      </div>
      {status && (preparing || (updating && !sync?.running) || status.status !== 'ready') ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-default)] px-4 py-3">
          <div className={`min-w-0 flex-1 space-y-1 text-13 ${statusClass}`} role="status">
            <div>
              {t(
                updating
                  ? `aibertMake.merge.status.${merge?.status ?? 'fetching'}`
                  : `settings.aibertMake.source.status.${displayStatus}`,
              )}
              {activeStatus?.phase ? ` · ${t(`aibertMake.source.phase.${activeStatus.phase}`)}` : ''}
              {activeStatus?.progress && (
                <>
                  {' · '}
                  <span>
                    {t(`aibertMake.source.gitProgress.${activeStatus.progress.stage}`)}
                  </span>{' '}
                  <span>({activeStatus.progress.percent}%)</span>
                </>
              )}
            </div>
            {!preparing && !updating && status.error && (
              <p>{t(`aibertMake.source.errors.${status.error}`)}</p>
            )}
            {(activeStatus?.phase === 'installing' || activeStatus?.phase === 'caching') && (
              <AIbertMakeDependencyProgress
                progress={activeStatus.dependencies}
                running={activeStatus.phase === 'installing'}
                cacheOnly={activeStatus.phase === 'caching'}
              />
            )}
          </div>
          <div className="flex shrink-0 flex-wrap justify-end gap-2">
            {preparing && onStop && (
              <Button variant="secondary" onClick={onStop}>
                {t('settings.aibertMake.source.stop')}
              </Button>
            )}
            {onPrepare && !preparing && status.status !== 'ready' && (
              <Tip text={t('settings.aibertMake.source.description')}>
                <Button variant="secondary" onClick={onPrepare} disabled={mergeBlocked}>
                  {t(
                    status.status === 'failed' || status.status === 'cancelled'
                      ? 'settings.aibertMake.source.retry'
                      : 'settings.aibertMake.source.prepare',
                  )}
                </Button>
              </Tip>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}
