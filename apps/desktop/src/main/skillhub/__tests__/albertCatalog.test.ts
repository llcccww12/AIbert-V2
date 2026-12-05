import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_ALBERT_ACCESS_TOKEN, TEST_ALBERT_ORIGIN } from '../../../test/vitest/albert-service-fixture.js';
import { fetchAlbertSkillCatalog, getAlbertSkillDownload } from '../albertCatalog';
import type { ApiFetchOptions } from '../../serverApiClient.desktop.js';
import { skillhubApiFetch } from '../hubApi';

const { fetch, locale } = vi.hoisted(() => ({ fetch: vi.fn(), locale: vi.fn() }));
vi.mock('../../serverApiClient.desktop.js', async () => ({
  ServerApiError: (await import('../../serverApiClient.js')).ServerApiError,
  serverApiFetch: fetch,
}));
vi.mock('../../albertLogin.js', async () => {
  const { createAlbertLoginStub } = await import('../../../test/vitest/albert-service-fixture.js');
  return createAlbertLoginStub(() => 'local:test-owner:1');
});
vi.mock('../../i18n.desktop.js', () => ({
  getResolvedMainLocale: locale,
}));

const skill = {
  id: '12345678-1234-1234-1234-123456789abc',
  name: 'deep-agents-memory',
  description: 'Package description',
  name_i18n: { 'zh-CN': '智能体长期记忆', en: 'Deep Agents Memory' },
  description_i18n: { 'zh-CN': '为智能体建立持久记忆。' },
  ownership_type: 'system',
  revision: 2,
  package_sha256: 'a'.repeat(64),
  package_size_bytes: 200,
};

function privateResponse(handler: (url: URL, options: ApiFetchOptions) => unknown) {
  fetch.mockImplementation(async (path: string, options: ApiFetchOptions) => {
    expect(options).toMatchObject({
      baseUrl: TEST_ALBERT_ORIGIN,
      token: TEST_ALBERT_ACCESS_TOKEN,
      redirect: 'error',
      skipAutoRefresh: true,
      skipSessionInvalidation: true,
    });
    options.beforeHop?.(TEST_ALBERT_ORIGIN);
    return handler(new URL(path, TEST_ALBERT_ORIGIN), options);
  });
}

describe('AIbert private skill catalog', () => {
  beforeEach(() => {
    fetch.mockReset();
    locale.mockReturnValue('zh-CN');
  });

  // Unit: the authenticated catalog adapter must use approved display copy
  // even when the package slug differs. Preserve the actual server skill ID.
  it('uses localized catalog copy without changing the server skill ID', async () => {
    privateResponse((url, init) => {
      expect(init.method ?? 'GET').toBe('GET');
      expect(url.pathname).toBe('/api/v1/skills');
      expect(url.searchParams.get('owner')).toBe('all');
      return { skills: [skill], total_count: 1 };
    });

    const result = await fetchAlbertSkillCatalog('/api/skills-hub/skills', {});
    expect(result).toMatchObject({
      total: 1,
      items: [{
        slug: skill.id,
        displayName: '智能体长期记忆',
        description: '为智能体建立持久记忆。',
        version: '2',
        owner: { type: 'system' },
      }],
    });
  });

  // Unit: file reads use the authenticated package preview with the selected revision and relative path.
  it('loads sibling files and their contents from the enterprise package', async () => {
    const index = { slug: skill.id, version: '2', files: [
      { path: 'SKILL.md', size: 200, language: 'markdown', truncated: false },
      { path: 'scripts/check.sh', size: 8, language: 'bash', truncated: false },
    ] };
    const script = { ...index.files[1], content: 'echo yes' };
    privateResponse(url => {
      expect(url.pathname).toBe('/api/v1/skills/' + skill.id + '/preview');
      expect(url.searchParams.get('version')).toBe('2');
      const path = url.searchParams.get('path');
      expect([null, 'scripts/check.sh']).toContain(path);
      return path ? script : index;
    });

    const endpoint = '/api/skills-hub/skills/' + skill.id;
    expect(await fetchAlbertSkillCatalog(endpoint + '/files?version=2', {})).toEqual(index);
    expect(await fetchAlbertSkillCatalog(endpoint + '/file?version=2&path=scripts%2Fcheck.sh', {})).toEqual(script);
  });

  // Unit: previews alone miss the install contract. A stale requested revision
  // must fail before an outdated package URL can leave the catalog adapter.
  it('binds a private package download to its catalog hash and rejects a stale revision', async () => {
    privateResponse((url, init) => {
      expect(url.pathname).toBe('/api/v1/skills/catalog-entries');
      expect(init.method).toBe('POST');
      expect(init.body).toEqual({ ids: [skill.id] });
      return { skills: [skill] };
    });

    await expect(getAlbertSkillDownload(skill.id, '2')).resolves.toMatchObject({
      url: `${TEST_ALBERT_ORIGIN}/api/v1/skills/${skill.id}/package?sha256=${skill.package_sha256}`,
      version: '2',
      zipSha256: skill.package_sha256,
      fileSize: skill.package_size_bytes,
    });
    await expect(getAlbertSkillDownload(skill.id, '1')).rejects.toMatchObject({
      code: 'VERSION_RACE', statusCode: 409,
    });
  });

  // Unit: the default private adapter rejects the legacy write route before it can reach HTTP.
  it('rejects the legacy publish route under the default private identity', async () => {
    await expect(skillhubApiFetch('/api/skills-hub/skills/publish/init', { method: 'POST' }))
      .rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });
    expect(fetch).not.toHaveBeenCalled();
  });
});
