import { describe, expect, it } from 'vitest';
import {
  ALBERT_BRAND_NAME,
  brandProductCopy,
  isAntigravityPluginId,
  isAntigravityProviderId,
} from '../branding.js';

// Unit regression for the locale presentation path: English and German compound
// words kept the old brand, and Japanese copy could follow an unspaced colon.
it('rebrands visible product copy while preserving links and identifiers', () => {
  const oldCopy = '内容:Cindy / Cindy-managed / Cloud-Cindy / AIbertAI';
  const identifiers = 'cindy://gift/code, https://cindy.app, help@cindy.app, `Cindy`, .cindy, CINDY_REGION, @Cindy';

  expect(brandProductCopy(`${oldCopy} (${identifiers})`, ALBERT_BRAND_NAME))
    .toBe(`内容:AIbert / AIbert-managed / Cloud-AIbert / AIbert (${identifiers})`);
  expect(brandProductCopy(oldCopy, 'Cindy')).toBe(oldCopy);
});

// Unit: the display matchers power installed plugin cards and engine/quota rows.
// PR #12735 missed modern root and namespaced installation keys, leaving the
// generic icon in those views. Bare IDs alone could not reproduce this fallback.
describe('Antigravity display identity', () => {
  it.each(['agy-plugin', '_root__agy-plugin', '_ns__local__agy-plugin', '_ns__example-org__agy-plugin'])(
    'recognizes the installed plugin and its provider for %s',
    (id) => {
      expect(isAntigravityPluginId(id)).toBe(true);
      expect(isAntigravityProviderId(`acp-plugin:${id}:agy`)).toBe(true);
      expect(isAntigravityProviderId(`remote:computer:acp-plugin:${id}:antigravity~second`)).toBe(true);
    },
  );

  it('keeps unrelated plugin and harness IDs on their own icon paths', () => {
    expect(isAntigravityPluginId('_root__agy-plugin-preview')).toBe(false);
    expect(isAntigravityProviderId('acp-plugin:_ns__local__other:agy')).toBe(false);
    expect(isAntigravityProviderId('acp-plugin:_root__agy-plugin:other')).toBe(false);
  });

  it('uses the exact legacy name only for plugin quota sources', () => {
    expect(isAntigravityProviderId('acp-plugin:legacy:cli', 'Antigravity')).toBe(true);
    expect(isAntigravityProviderId('remote:computer:acp-plugin:legacy:cli', ' ANTIGRAVITY ')).toBe(true);
    expect(isAntigravityProviderId('acp-plugin:legacy:cli', 'Antigravity Preview')).toBe(false);
    expect(isAntigravityProviderId('codex:account', 'Antigravity')).toBe(false);
  });
});
