import assert from 'node:assert/strict';
export default {
  name: 'rich-answer',
  entry: './rich-answer-fixture.tsx',
  viewport: { width: 560, height: 480 },
  real: 'RichAnswer controls, message preview, explicit click, submitted state and theme tokens',
  notCovered: 'Real host sending, queue delivery and model continuation; covered separately in isolated Desktop.',
  stubs: {
    'src/renderer/contexts/AuthContext': 'export const useAuth = () => ({ user: { id: "rich-fixture" } }); export const useOptionalAuthUser = () => null; export const useOptionalDataOwnerGeneration = () => 0;',
  },
  cases: {
    default: { about: 'Edit values and explicitly submit the displayed message' },
    choices: { about: 'Rich answer choices flow across available space', viewport: { width: 760, height: 520 } },
    'choices-narrow': { about: 'Long mixed-language choice labels wrap in one column at 320px', viewport: { width: 320, height: 520 } },
    narrow: { about: 'Controls and submitted message at 320px', viewport: { width: 320, height: 520 } },
    readonly: { about: 'Read-only history cannot send a message' },
    'argument-limit': { about: '#13479: a send expression with 33 entries keeps selection editable and explains the limit at 320px', viewport: { width: 320, height: 520 } },
    'invalid-image': { about: '#9158: invalid image references offer explicit redelivery rather than reloading the placeholder' },
    'invalid-image-narrow': { about: 'Invalid image recovery wraps at 320px', viewport: { width: 320, height: 520 } },
    'invalid-image-readonly': { about: 'Read-only invalid images cannot submit recovery messages' },
  },
  async check(page, ui) {
    if (ui.case.startsWith('choices')) {
      const choice = page.getByRole('button', { name: /ReviewDesktop/ });
      const group = page.locator('[data-rich-node="choices"]');
      await choice.waitFor();
      const geometry = await group.evaluate(node => {
        const buttons = [...node.querySelectorAll('button')];
        const groupBounds = node.getBoundingClientRect();
        const label = buttons[1].firstElementChild;
        const range = document.createRange();
        range.selectNodeContents(label);
        const lines = [...range.getClientRects()].filter(rect => rect.width > 0);
        return {
          fits: buttons.every(button => {
            const bounds = button.getBoundingClientRect();
            return bounds.left >= groupBounds.left && bounds.right <= groupBounds.right + 1
              && button.scrollWidth <= button.clientWidth + 1;
          }),
          tops: buttons.map(button => button.getBoundingClientRect().top),
          lineCount: new Set(lines.map(rect => rect.top)).size,
        };
      });
      assert.equal(geometry.fits, true);
      if (ui.case.endsWith('narrow')) {
        assert.equal(new Set(geometry.tops).size, 3);
        assert.ok(geometry.lineCount > 1);
      } else {
        assert.ok(new Set(geometry.tops).size < 3);
      }
      assert.equal(await page.getByTestId('sent-messages').innerText(), '');
      await ui.capture('choices');
      await choice.click();
      await page.waitForFunction(() => document.querySelector('[data-testid="sent-messages"]').textContent === '请先核对兼容性。');
      assert.equal(await choice.isDisabled(), true);
      assert.equal(await page.getByRole('button', { name: '采用摘要', exact: true }).isEnabled(), true);
      return;
    }
    if (ui.case.startsWith('invalid-image')) {
      assert.equal(await page.getByRole('status').innerText(), await ui.t('richAnswer.invalidImageReference'));
      const button = page.getByRole('button', { name: await ui.t('richAnswer.requestImageAgain'), exact: true });
      assert.equal(await page.getByTestId('sent-messages').innerText(), '');
      assert.equal(await page.locator('img').count(), 0);
      if (ui.case.endsWith('readonly')) { assert.equal(await button.isDisabled(), true); return; }
      const message = await ui.t('richAnswer.requestImageAgainMessage', { name: JSON.stringify('图片对比'), source: JSON.stringify('aibert-media://__SCALE__') });
      assert.equal(await page.getByText(message, { exact: true }).count(), 1);
      await ui.capture('invalid-image');
      await button.click();
      await page.getByRole('button', { name: await ui.t('richAnswer.sent'), exact: true }).waitFor();
      assert.equal(await page.getByTestId('sent-messages').innerText(), message);
      await ui.capture('requested');
      return;
    }
    const button = page.getByRole('button', { name: '请帮我安排' });
    if (ui.case === 'argument-limit') {
      const destination = page.getByLabel('目的地');
      await destination.selectOption('博物馆');
      assert.equal(await destination.inputValue(), '博物馆');
      assert.equal(await button.isDisabled(), true);
      assert.equal(await page.getByTestId('sent-messages').innerText(), '');
      const explanation = page.getByRole('status');
      assert.equal(await explanation.count(), 1);
      assert.equal(await explanation.textContent(), await ui.t('richAnswer.sendTooManyArguments', { limit: 32 }));
      return;
    }
    if (await button.isDisabled()) { assert.equal(await page.getByTestId('sent-messages').innerText(), ''); return; }
    await page.getByLabel('目的地').selectOption('博物馆');
    assert.equal(await page.getByTestId('sent-messages').innerText(), '');
    await ui.capture('edited');
    await button.click();
    await page.getByRole('button', { name: await ui.t('richAnswer.sent'), exact: true }).waitFor();
    assert.equal(await page.getByTestId('sent-messages').innerText(), '请安排周末去博物馆。慢慢逛，不赶时间');
    await ui.capture('submitted');
  },
};
