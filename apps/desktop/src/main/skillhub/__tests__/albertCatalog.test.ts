import { describe, expect, it, vi } from 'vitest';
import { fetchAlbertSkillCatalog } from '../albertCatalog';

const { json, locale } = vi.hoisted(() => ({ json: vi.fn(), locale: vi.fn() }));
vi.mock('../../albertApiClient.js', () => ({
  getAlbertApiSession: async () => ({ json }),
}));
vi.mock('../../serverApiClient.desktop.js', async () => ({
  ServerApiError: (await import('../../serverApiClient.js')).ServerApiError,
}));
vi.mock('../../i18n.desktop.js', () => ({
  getResolvedMainLocale: locale,
}));

describe('AIbert private skill catalog', () => {
  // Unit: cover the authenticated catalog adapter, which previously displayed
  // the package slug even when the response included an approved display title.
  it('uses localized catalog copy without changing the server skill ID', async () => {
    locale.mockReturnValue('zh-CN');
    json.mockResolvedValueOnce({
      skills: [{
        id: '12345678-1234-1234-1234-123456789abc',
        name: 'deep-agents-memory',
        description: 'Package description',
        name_i18n: { 'zh-CN': '智能体长期记忆', en: 'Deep Agents Memory' },
        description_i18n: { 'zh-CN': '为智能体建立持久记忆。' },
        ownership_type: 'system',
        revision: 2,
      }],
      total_count: 1,
    });

    const result = await fetchAlbertSkillCatalog('/api/skills-hub/skills', {});
    expect(result).toMatchObject({
      total: 1,
      items: [{
        slug: '12345678-1234-1234-1234-123456789abc',
        displayName: '智能体长期记忆',
        description: '为智能体建立持久记忆。',
        version: '2',
        owner: { type: 'system' },
      }],
    });
  });

  // Unit: enterprise file list and file reads must use the authenticated
  // package preview, with the selected revision and relative path intact.
  it('loads sibling files and their contents from the enterprise package', async () => {
    const id = '12345678-1234-1234-1234-123456789abc';
    const index = { slug: id, version: '2', files: [
      { path: 'SKILL.md', size: 200, language: 'markdown', truncated: false },
      { path: 'scripts/check.sh', size: 8, language: 'bash', truncated: false },
    ] };
    const script = { ...index.files[1], content: 'echo yes' };
    json.mockResolvedValueOnce(index).mockResolvedValueOnce(script);
    const endpoint = '/api/skills-hub/skills/' + id;
    expect(await fetchAlbertSkillCatalog(endpoint + '/files?version=2', {})).toEqual(index);
    expect(json).toHaveBeenLastCalledWith('/api/v1/skills/' + id + '/preview?version=2', expect.any(Object));
    expect(await fetchAlbertSkillCatalog(endpoint + '/file?version=2&path=scripts%2Fcheck.sh', {})).toEqual(script);
    expect(json).toHaveBeenLastCalledWith('/api/v1/skills/' + id + '/preview?version=2&path=scripts%2Fcheck.sh', expect.any(Object));
  });
});
