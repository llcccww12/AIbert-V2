import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { ErrorNotice } from '@/components/ui/error-notice';
import { Select } from '@/components/ui/select';
import { SettingsCard, SettingsRow, SettingsSection } from '@/components/ui/settings-rows';
import { Spinner } from '@/components/ui/spinner';
import { useAuth } from '@/contexts/AuthContext';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import { extractIpcError } from '@/utils/ipcError';
import type { PluginUsageSummary } from '../../../../shared/pluginUsage';

type Subjects = Awaited<ReturnType<Window['electronAPI']['ghosts']['usageHistory']>>;
type ReadState<T> = { status: 'loading' | 'unsupported' | 'failed' } | { status: 'ready'; data: T };

function failure(error: unknown): 'unsupported' | 'failed' {
  return extractIpcError(error)?.code === 'UNSUPPORTED_CAPABILITY' ? 'unsupported' : 'failed';
}

/** Remount the views at the same account boundary as the preload RPCs. */
export function PluginUsageHistory() {
  const { dataOwnerId, dataOwnerGeneration } = useAuth();
  return <OwnedPluginUsageHistory key={JSON.stringify([dataOwnerId, dataOwnerGeneration])} />;
}

function OwnedPluginUsageHistory() {
  const { t } = useTranslation();
  const [subjects, setSubjects] = useState<ReadState<Subjects>>({ status: 'loading' });
  const [selectedId, setSelectedId] = useState<string>();
  const [revision, setRevision] = useState(0);
  const entries = subjects.status === 'ready' ? subjects.data : [];
  const selection = entries.find(entry => entry.subjectId === selectedId) ?? entries[0];

  useEffect(() => {
    const owner = getDataOwnerGeneration();
    const api = window.electronAPI?.ghosts;
    if (!api?.usageHistory) {
      setSubjects({ status: 'unsupported' });
      return;
    }
    let cancelled = false;
    void api.usageHistory().then(
      data => {
        if (!cancelled && isDataOwnerGenerationCurrent(owner)) setSubjects({ status: 'ready', data });
      },
      error => {
        if (!cancelled && isDataOwnerGenerationCurrent(owner)) setSubjects({ status: failure(error) });
      },
    );
    return () => { cancelled = true; };
  }, [revision]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {entries.length > 0 && selection && (
          <Select data-settings-search-action="Read usage for the selected plugin" label={t('usageHistory.pluginUsage.plugins')} value={selection.subjectId}
            options={entries.map(entry => ({ value: entry.subjectId, label: entry.displayName }))}
            onValueChange={setSelectedId} />
        )}
        {subjects.status !== 'unsupported' && (
          <Button data-settings-search-action="Refresh the current computer’s plugin usage"
            variant="secondary" size="sm" className="ml-auto" disabled={subjects.status === 'loading'}
            onClick={() => {
              setSubjects({ status: 'loading' });
              setRevision(value => value + 1);
            }}>{t('usageHistory.pluginUsage.refresh')}</Button>
        )}
      </div>
      <PluginUsageStatus value={subjects} />
      {subjects.status === 'ready' && !selection && (
        <p role="status" className="text-13 text-[var(--text-secondary)]">{t('usageHistory.pluginUsage.empty')}</p>
      )}
      {selection && <PluginUsageDetails key={selection.subjectId} subjectId={selection.subjectId} />}
    </div>
  );
}

function PluginUsageStatus({ value }: { value: ReadState<unknown> }) {
  const { t } = useTranslation();
  if (value.status === 'loading') return <Spinner size={16} role="status" aria-label={t('ccAgent.common.loading')} />;
  if (value.status === 'unsupported') {
    return <p role="status" className="text-13 text-[var(--text-secondary)]">{t('usageHistory.pluginUsage.unsupported')}</p>;
  }
  if (value.status === 'failed') return <ErrorNotice role="alert" message={t('usageHistory.pluginUsage.loadFailed')} />;
  return null;
}

function PluginUsageDetails({ subjectId }: { subjectId: string }) {
  const { t, i18n } = useTranslation();
  const [result, setResult] = useState<ReadState<PluginUsageSummary | null>>({ status: 'loading' });
  useEffect(() => {
    const owner = getDataOwnerGeneration();
    const api = window.electronAPI?.ghosts;
    if (!api?.usageHistorySummary) {
      setResult({ status: 'unsupported' });
      return;
    }
    let cancelled = false;
    void api.usageHistorySummary(subjectId).then(
      data => {
        if (!cancelled && isDataOwnerGenerationCurrent(owner)) setResult({ status: 'ready', data });
      },
      error => {
        if (!cancelled && isDataOwnerGenerationCurrent(owner)) setResult({ status: failure(error) });
      },
    );
    return () => { cancelled = true; };
  }, [subjectId]);

  if (result.status !== 'ready') return <PluginUsageStatus value={result} />;
  const summary = result.data;
  if (!summary) {
    return <p role="status" className="text-13 text-[var(--text-secondary)]">{t('usageHistory.pluginUsage.empty')}</p>;
  }
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const count = new Intl.NumberFormat(locale);
  const time = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });

  return (
    <>
      <SettingsSection title={t('usageHistory.summary.title')} description={summary.deviceName || undefined}>
        <SettingsCard>
          <SettingsRow title={t('usageHistory.pluginUsage.totalCalls')} value={count.format(summary.totalCalls)} />
          <SettingsRow title={t('usageHistory.pluginUsage.callsLast7Days')} value={count.format(summary.callsLast7Days)} />
          {summary.lastUsedAt !== null && (
            <SettingsRow title={t('usageHistory.pluginUsage.lastUsed')} value={time.format(summary.lastUsedAt)} />
          )}
        </SettingsCard>
      </SettingsSection>
      {summary.recentTasks.length > 0 && (
        <SettingsSection title={t('bots.glance.recentTasks')}>
          <SettingsCard>
            {summary.recentTasks.map(task => (
              <SettingsRow key={task.sessionId} title={task.title || t('chat.botStartedTasks.untitled')}
                value={time.format(task.lastUsedAt)} />
            ))}
          </SettingsCard>
        </SettingsSection>
      )}
    </>
  );
}
