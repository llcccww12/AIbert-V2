import assert from 'node:assert/strict';

export default {
  name: 'host-project-search',
  entry: './fixture.tsx',
  viewport: { width: 340, height: 420 },
  real: 'SearchPanel, useProjectSearch, SearchResults, desktop themes and translations',
  notCovered: 'The wire path and scoped ripgrep are verified separately in the native Host integration tests',
  cases: {
    default: { about: 'Project results after the search finishes' },
    'old-host': { about: 'Localized feedback when the attached Host does not support project search' },
  },
  async check(page, ui) {
    await page.getByRole('textbox').fill('needle');
    if (ui.case === 'old-host') {
      const expected = await ui.t('ccAgent.workdirBrowse.searchPanel.hostUnavailable');
      const status = page.getByRole('status');
      await status.getByText(expected, { exact: true }).waitFor();
      assert.ok(await status.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    } else {
      await page.getByText('index.ts', { exact: true }).waitFor();
    }
    await ui.capture('search');
  },
};
