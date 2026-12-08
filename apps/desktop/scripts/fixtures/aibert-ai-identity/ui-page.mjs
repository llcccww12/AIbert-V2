import assert from 'node:assert/strict';

export default {
  name: 'aibert-ai-identity', entry: './fixture.tsx',
  viewport: { width: 1000, height: 760 },
  real: 'ProvidersSection, provider list and detail names, model list, translations and themes',
  notCovered: 'Live sign-in, key management, quota reads and actual gateway routing; identity is fixture data',
  stubs: Object.fromEntries([
    'contexts/AuthContext', 'hooks/useProviders', 'hooks/useApiKey', 'hooks/useModelAccessStatus',
    'hooks/useModelAccessCreditUsage', 'hooks/useClaudeAccountUsage', 'hooks/useXdAssetPrimaryAction',
    'hooks/useCodexAuth',
  ].map(module => [`src/renderer/${module}`, './state.ts'])),
  cases: {
    'enterprise-points': { about: 'Enterprise models use a server-managed header with the member’s points and reset time' },
    default: { about: 'Personal AIbert AI in provider list and details' },
    xd: { about: 'XD AIbert AI in provider list and details' },
    organization: { about: 'Long enterprise name with the original Auto model name' },
  },
  async check(page, ui) {
    if (ui.case === 'enterprise-points') {
      await page.getByText(await ui.t('settings.providers.enterprise.title'), { exact: true }).first().waitFor();
      const summary = page.getByTestId('enterprise-points-summary');
      await summary.getByText(await ui.t('menubar.balance.points', { amount: new Intl.NumberFormat(ui.locale).format(9977) }), { exact: true }).waitFor();
      const today = await ui.t('menubar.fact.todaySpent');
      assert.equal(await summary.getByText(today, { exact: true }).count(), 0);
      const viewUsage = await ui.t('settings.providers.xd.asset.viewUsage');
      await summary.getByRole('button', { name: viewUsage, exact: true }).click();
      const details = page.getByRole('dialog', { name: viewUsage });
      await details.getByText(await ui.t('menubar.balance.points', { amount: new Intl.NumberFormat(ui.locale).format(23) }), { exact: true }).waitFor();
      await details.getByText(await ui.t('settings.providers.enterprise.resets'), { exact: true }).waitFor();
      await ui.capture('usage-details');
      await page.keyboard.press('Escape');
      await details.waitFor({ state: 'hidden' });
      const advanced = await ui.t('settings.providers.models.advanced.openAria', { name: 'DeepSeek-V4-Flash' });
      await page.getByRole('button', { name: advanced, exact: true }).click();
      const modelDetails = page.getByRole('dialog', { name: 'DeepSeek-V4-Flash', exact: true });
      await modelDetails.getByText('deepseek-v4-flash', { exact: true }).waitFor();
      assert.equal(await modelDetails.getByText('00000000-0000-4000-8000-000000000001').count(), 0);
      assert.equal(await modelDetails.locator('header svg[viewBox="0 0 24 24"] path[fill="currentColor"]').count(), 1);
      await ui.capture('enterprise-model-details');
      return;
    }
    const suffix = ui.case === 'default' ? await ui.t('settings.providers.xd.personal')
      : ui.case === 'xd' ? await ui.t('settings.providers.xd.xdOrganization') : 'Example International Game Studio';
    const name = `${await ui.t('settings.providers.xd.title')} · ${suffix}`;
    await page.getByText(name, { exact: true }).first().waitFor();
    assert.ok(await page.getByText(name, { exact: true }).count() >= 2);
    if (ui.case !== 'organization') {
      assert.ok(await page.getByText(name, { exact: true }).first()
        .evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Account suffix must fit in the provider list');
    }
    await page.getByText('Auto', { exact: true }).first().waitFor();
  },
};
