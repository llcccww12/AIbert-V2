import { AppFrame, mountPage } from '../../ui-page/harness';
import { UsageHistorySection } from '../../../src/renderer/components/settings/usage/UsageHistorySection';

mountPage({
  host: ctx => ({
    ghosts: {
      usageHistory: async () => {
        if (ctx.case === 'old-host') throw new Error('[UNSUPPORTED_CAPABILITY] fixture');
        return [{ subjectId: 'fixture-plugin', displayName: 'Project Notes', ghostId: 'notes', sourceKind: 'manual' }];
      },
      usageHistorySummary: async () => ({
        subjectId: 'fixture-plugin', recordingStartedAt: 1796500000000, lastUsedAt: 1796500000000,
        until: 1796600000000, totalCalls: 124, callsLast7Days: 18, deviceName: 'Studio',
        recentTasks: [{ sessionId: 'fixture-task', title: '整理项目会议纪要', lastUsedAt: 1796500000000 }],
      }),
    },
  }),
  render: () => (
    <AppFrame header={false}>
      <main className="mx-auto w-full max-w-3xl overflow-auto px-6 py-5" data-ui-page-subject>
        <UsageHistorySection />
      </main>
    </AppFrame>
  ),
});
