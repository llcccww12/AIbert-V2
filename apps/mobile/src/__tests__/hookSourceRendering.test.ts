
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { i18n } from '@/i18n';
import {
  MOBILE_IM_PLATFORMS,
  imSourceHeaderTitle,
  isMobileImPlatform,
} from '@/session/messageSourceLabels';

describe('IM source header text', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('zh-CN');
  });

  afterEach(async () => {
    await i18n.changeLanguage('zh-CN');
  });

  it('labels every supported platform with the shared zh-CN wording', () => {
    expect(MOBILE_IM_PLATFORMS.map((im) => imSourceHeaderTitle(im))).toEqual([
      'AIbert · 来自 Slack',
      'AIbert · 来自 Telegram',
      'AIbert · 来自 X',
      'AIbert · 来自 飞书',
      'AIbert · 来自 Lark',
      'AIbert · 来自 Discord',
      'AIbert · 来自 微信',
      'AIbert · 来自 企业微信',
      'AIbert · 来自 钉钉',
      'AIbert · 来自 iMessage',
    ]);
  });

  it('fails closed on unknown platforms', () => {
    expect(isMobileImPlatform('feishu')).toBe(true);
    expect(isMobileImPlatform('imessage')).toBe(true);
    expect(isMobileImPlatform('myspace')).toBe(false);
    expect(isMobileImPlatform(undefined)).toBe(false);
  });

  it('localizes existing platform names', async () => {
    const expected: Record<string, string> = {
      en: 'AIbert · from Feishu',
      'zh-TW': 'AIbert · 來自 飛書',
      ja: 'AIbert · Feishu から',
      ko: 'AIbert · Feishu에서',
    };
    for (const [locale, text] of Object.entries(expected)) {
      await i18n.changeLanguage(locale);
      expect(imSourceHeaderTitle('feishu')).toBe(text);
    }
  });

  // #9266 unit regression: the real header helper must resolve iMessage in each
  // locale; the old Feishu-only cases missed the absent platform translation.
  it.each([
    ['en', 'AIbert · from iMessage'],
    ['es', 'AIbert · de iMessage'],
    ['fr', 'AIbert · depuis iMessage'],
    ['de', 'AIbert · von iMessage'],
    ['pt-PT', 'AIbert · de iMessage'],
    ['pt-BR', 'AIbert · de iMessage'],
    ['zh-CN', 'AIbert · 来自 iMessage'],
    ['zh-TW', 'AIbert · 來自 iMessage'],
    ['zh-Hant-x-lzh', 'AIbert · 自 iMessage 來'],
    ['zh-Hans-x-lzh', 'AIbert · 自 iMessage 来'],
    ['ja', 'AIbert · iMessage から'],
    ['ko', 'AIbert · iMessage에서'],
  ])('localizes the iMessage header in %s', async (locale, text) => {
    await i18n.changeLanguage(locale);
    expect(imSourceHeaderTitle('imessage')).toBe(text);
  });
});
