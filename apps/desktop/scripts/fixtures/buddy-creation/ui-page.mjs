import assert from 'node:assert/strict';

export default {
  name: 'buddy-creation', entry: './fixture.tsx', viewport: { width: 800, height: 680 },
  real: 'BotRosterView, botStore optimistic creation, portrait picker, model editor, buttons, translations and themes',
  notCovered: 'Host persistence, account bootstrap, model execution and remote devices; unit tests cover completion and failure/retry',
  stubs: {
    'src/renderer/contexts/AuthContext': { partial: 'export const useAuth = () => ({ dataOwnerId: null });' },
    'src/renderer/hooks/useModelRouteDevices': 'export const useModelRouteDevices = () => ({ devices: [], leadAgentDeviceId: null });',
  },
  cases: {
    default: { about: 'Pending optimistic creation must not show a duplicate-name error (#10298)' },
    portraits: { about: 'Each bundled portrait replaces the preview in the creation dialog' },
  },
  async ready(page) {
    await page.getByRole('dialog').waitFor();
    await page.locator('input').fill('Mika');
    await page.waitForFunction(() => !document.querySelector('button[type="submit"]')?.disabled);
  },
  async check(page, ui) {
    if (ui.case === 'portraits') {
      // Exercise the six bundled images and the actual canvas export.
      const trigger = page.getByRole('button', {
        name: await ui.t('bots.profile.changeAvatar'),
      });
      const names = ['AIbert'];
      for (const style of ['smile', 'wave', 'antenna', 'headlamp', 'headset']) {
        names.push(await ui.t(`bots.portraits.${style}`));
      }
      const readPortrait = () => trigger.locator('img').evaluate(async (image) => {
        await image.decode();
        return image.src;
      });
      const initialPortrait = await readPortrait();
      const sources = new Set();
      for (const name of names) {
        await trigger.click();
        const option = page.getByRole('button', { name, exact: true });
        if (name === names[0]) {
          await page.getByRole('button', { name: await ui.t('bots.guided.upload') }).waitFor();
          await ui.capture('portraits');
        }
        await option.click();
        await option.waitFor({ state: 'hidden' });
        const selected = await readPortrait();
        if (name === names[0]) assert.equal(selected, initialPortrait);
        sources.add(selected);
      }
      assert.equal(sources.size, names.length);
      return;
    }
    await page.locator('button[type="submit"]').click();
    await page.waitForFunction(() => document.querySelector('button[type="submit"]')?.disabled);
    // Wait until the real store has emitted the optimistic row, not only the local busy state.
    await page.waitForFunction(() => window.__buddyCreationPending === true);
    await ui.capture('creating');
    assert.equal(await page.getByRole('alert').count(), 0, 'Its own optimistic profile is not a duplicate');
  },
};
