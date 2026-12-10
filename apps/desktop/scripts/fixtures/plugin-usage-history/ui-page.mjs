import assert from 'node:assert/strict';

export default {
  name: 'plugin-usage-history',
  entry: './fixture.tsx',
  viewport: { width: 780, height: 640 },
  real: 'Usage History tabs, plugin selector, summary and recent tasks, semantic themes and localized states',
  notCovered: 'Host and SQLite data are mocked at the preload API boundary; the Host query has a separate integration test',
  stubs: {
    'src/renderer/contexts/AuthContext': { partial: "export const useAuth=()=>({ user:null,dataOwnerId:'fixture',dataOwnerGeneration:1 });" },
    'src/renderer/hooks/useUsageHistory': { partial: `const zero = {amount:0,currency:"USD",approximate:false,kind:"actual-cost"}; const history = {
      generatedAt:1796600000000,todayKey:"2026-12-07",days:[],modelDaily:[],models:[],devices:[],
      totals:{today:zero,last7Days:zero,last30Days:zero,allTime:zero},totalsEstimatedMoney:{today:null,last7Days:null,last30Days:null,allTime:null}
    }; export const useUsageHistory=()=>({history,refreshing:false});` },
  },
  cases: {
    default: { about: 'Select Plugins from Usage History and read the current host summary' },
    'old-host': { about: 'Clearly distinguish older hosts from an empty history' },
  },
  async check(page, ui) {
    await page.getByRole('tab', { name: await ui.t('usageHistory.pluginUsage.plugins') }).click();
    if (ui.case === 'old-host') {
      await page.getByText(await ui.t('usageHistory.pluginUsage.unsupported'), { exact: true }).waitFor();
      assert.equal(await page.getByText(await ui.t('usageHistory.pluginUsage.empty'), { exact: true }).count(), 0);
    } else {
      await page.getByText('124', { exact: true }).waitFor();
      await page.getByText('Studio', { exact: true }).waitFor();
      await page.getByText('整理项目会议纪要', { exact: true }).waitFor();
    }
    await ui.capture('plugins');
  },
};
