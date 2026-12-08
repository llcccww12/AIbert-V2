import { afterAll, describe, expect, it, vi } from 'vitest';
import { deviceLinkProjectKey, projectKeyForDeepLink, projectIdentityKey } from '../../shared/projectKeys';

import {
  buildProjectDeepLink,
  buildSessionDeepLink,
  buildSessionMessageDeepLink,
  parseProjectDeepLinkHref,
  parseSessionDeepLinkHref,
  PROJECT_DEEP_LINK_RE_SOURCE,
  SESSION_DEEP_LINK_RE_SOURCE,
} from '../lib/deepLink';

// This suite exercises the retained Cindy edition, including xdt-maker links.
vi.hoisted(() => { vi.stubEnv('EXPO_PUBLIC_ALBERT_BRAND', '0'); });
afterAll(() => vi.unstubAllEnvs());

describe('buildProjectDeepLink(严格编码,review P2)', () => {
  it('keeps same-path projects on different hosts distinct after copying and pasting', () => {
    const dir = "/repos/Cindy (test)";
    const local = projectIdentityKey('local', dir, null);
    const studio = deviceLinkProjectKey('studio', dir);
    const ssh = projectIdentityKey('remote', dir, 'host:22');
    for (const key of [studio, ssh]) {
      const href = buildProjectDeepLink(key);
      expect(href.match(new RegExp(PROJECT_DEEP_LINK_RE_SOURCE))?.[0]).toBe(href);
      const target = parseProjectDeepLinkHref(href)!.workingDir;
      expect(projectKeyForDeepLink(target, 'laptop')).toBe(key);
      expect(projectKeyForDeepLink(target, 'studio')).toBe(key === studio ? local : ssh);
    }
  });

  it('escapes !\'()* so generated links never contain bare matcher delimiters', () => {
    const workingDir = "/Users/alice/Projects/my(app)'s dir!*";
    const href = buildProjectDeepLink(workingDir);
    // 生成一律主 scheme;切片按主 scheme 前缀长度(双 scheme 后长度不同)。
    expect(href.startsWith('aibert://project/')).toBe(true);
    expect(/[!'()]/.test(href.slice('aibert://project/'.length))).toBe(false);
    // 解析端零改动:decodeURIComponent 原生可解严格编码,roundtrip 不变形。
    expect(parseProjectDeepLinkHref(href)).toEqual({ workingDir });
    // 文本匹配白名单能吃下整条生成的链接(不在括号处截断)。
    const match = href.match(new RegExp(PROJECT_DEEP_LINK_RE_SOURCE));
    expect(match?.[0]).toBe(href);
  });
});

describe('parseSessionDeepLinkHref', () => {
  it('parses a bare session href', () => {
    expect(parseSessionDeepLinkHref('aibert://session/abc-123')).toEqual({
      sessionId: 'abc-123',
      messageClientId: null,
      deviceId: null,
    });
  });

  it('roundtrips builder output including message anchor', () => {
    expect(parseSessionDeepLinkHref(buildSessionDeepLink('id with space'))).toEqual({
      sessionId: 'id with space',
      messageClientId: null,
      deviceId: null,
    });
    expect(parseSessionDeepLinkHref(buildSessionMessageDeepLink('abc', 'client/9'))).toEqual({
      sessionId: 'abc',
      messageClientId: 'client/9',
      deviceId: null,
    });
  });

  it('ignores empty or malformed message anchor but keeps session id', () => {
    expect(parseSessionDeepLinkHref('aibert://session/abc?message=')).toEqual({
      sessionId: 'abc',
      messageClientId: null,
      deviceId: null,
    });
    expect(parseSessionDeepLinkHref('aibert://session/abc?message=%ZZ')).toEqual({
      sessionId: 'abc',
      messageClientId: null,
      deviceId: null,
    });
    expect(parseSessionDeepLinkHref('aibert://session/abc?foo=1&message=m1')).toEqual({
      sessionId: 'abc',
      messageClientId: 'm1',
      deviceId: null,
    });
  });

  it('strips fragments and trailing slashes', () => {
    expect(parseSessionDeepLinkHref('aibert://session/abc/#frag')).toEqual({
      sessionId: 'abc',
      messageClientId: null,
      deviceId: null,
    });
  });

  it('rejects non-session hrefs and empty ids', () => {
    expect(parseSessionDeepLinkHref('aibert://project/dir')).toBeNull();
    expect(parseSessionDeepLinkHref('aibert://session/')).toBeNull();
    expect(parseSessionDeepLinkHref('https://example.com')).toBeNull();
    expect(parseSessionDeepLinkHref('aibert://session/%ZZ')).toBeNull();
  });
});

// 远程会话深链冻结归属设备(`?device=`):生成/解析对称,旧格式回退 null。
describe('session deep link device parameter', () => {
  it('freezes deviceId into the link and roundtrips through the parser', () => {
    const href = buildSessionDeepLink('abc-123', { deviceId: 'dev-mac~1' });
    expect(href).toBe('aibert://session/abc-123?device=dev-mac~1');
    expect(parseSessionDeepLinkHref(href)).toEqual({
      sessionId: 'abc-123',
      messageClientId: null,
      deviceId: 'dev-mac~1',
    });
  });

  it('combines message anchor and device parameter', () => {
    const href = buildSessionMessageDeepLink('abc', 'client/9', { deviceId: 'dev-1' });
    expect(href).toBe('aibert://session/abc?message=client%2F9&device=dev-1');
    expect(parseSessionDeepLinkHref(href)).toEqual({
      sessionId: 'abc',
      messageClientId: 'client/9',
      deviceId: 'dev-1',
    });
  });

  it('omits the parameter for local sessions (null/undefined deviceId)', () => {
    expect(buildSessionDeepLink('abc', { deviceId: null })).toBe('aibert://session/abc');
    expect(buildSessionMessageDeepLink('abc', 'm1', {})).toBe('aibert://session/abc?message=m1');
  });

  it('ignores empty or malformed device values but keeps the rest of the link', () => {
    expect(parseSessionDeepLinkHref('aibert://session/abc?device=')).toEqual({
      sessionId: 'abc',
      messageClientId: null,
      deviceId: null,
    });
    expect(parseSessionDeepLinkHref('aibert://session/abc?device=%ZZ&message=m1')).toEqual({
      sessionId: 'abc',
      messageClientId: 'm1',
      deviceId: null,
    });
  });

  it('is fully matched by the free-text session link pattern', () => {
    const href = buildSessionMessageDeepLink('abc', 'm1', { deviceId: 'dev-1' });
    const match = `看这条 ${href}。`.match(new RegExp(SESSION_DEEP_LINK_RE_SOURCE));
    expect(match?.[0].replace(/[.,;:!?]+$/, '')).toBe(href);
  });
});

// 双 scheme 收敛:生成一律 aibert://,解析 cindy + 历史 xdt-maker 都认
// (上面的 aibert:// 用例即历史 scheme 回归)。
describe('dual scheme (cindy primary + legacy xdt-maker)', () => {
  it('builders emit the primary aibert:// scheme', () => {
    expect(buildSessionDeepLink('abc-123')).toBe('aibert://session/abc-123');
    expect(buildSessionMessageDeepLink('abc-123', 'm1')).toBe(
      'aibert://session/abc-123?message=m1',
    );
    expect(buildProjectDeepLink('/tmp/x')).toBe('aibert://project/%2Ftmp%2Fx');
  });

  it('parsers accept primary-scheme aibert:// hrefs', () => {
    expect(parseSessionDeepLinkHref('aibert://session/abc-123?message=m1')).toEqual({
      sessionId: 'abc-123',
      messageClientId: 'm1',
      deviceId: null,
    });
    expect(parseProjectDeepLinkHref('aibert://project/%2Ftmp%2Fx')).toEqual({
      workingDir: '/tmp/x',
    });
    expect(parseSessionDeepLinkHref('aibert://session/')).toBeNull();
  });
});
