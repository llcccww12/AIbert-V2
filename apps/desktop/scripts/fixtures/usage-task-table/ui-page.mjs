export default {
  name: 'usage-task-table',
  entry: './usage-task-table-fixture.tsx',
  viewport: { width: 1100, height: 320 },
  real: 'UsageTaskTable, UsageModelTable, current model/provider labels, translations and themes',
  notCovered: 'Usage collection, model switching and navigation to live tasks',
  cases: {
    default: { about: 'Historical token total next to the current task configuration' },
    'enterprise-model': { about: 'Enterprise model names in historical model usage and task usage' },
  },
  async ready(page) { await page.getByRole('table').first().waitFor(); },
};
