import { BRAND_NAME, brandProductCopy } from '@aibert/maker-shared/branding';
import { getAlbertApiSession } from '../albertApiClient.js';
import { getResolvedMainLocale } from '../i18n.desktop.js';
import { ServerApiError, type ApiFetchOptions } from '../serverApiClient.desktop.js';
import type { HubSkillInfoForDesktop } from './infoMapping.js';

interface Tag {
  id: string;
  name: string;
}

interface CatalogSkill {
  id: string;
  name: string;
  description: string;
  name_i18n?: Record<string, string>;
  description_i18n?: Record<string, string>;
  revision: number;
  updated_at?: string;
  ownership_type: string;
  package_sha256: string;
  package_size_bytes: number;
  user?: { id: string; name: string };
  tags?: Tag[];
}

function displayTag(tag: Tag) {
  return { slug: tag.id, name: brandProductCopy(tag.name) };
}

const categoryOrder = ['集成', '自动化', '研究', '开发', '效率', '沟通', '创意', '知识', '智能体', '运维', '安全', '金融', '生活方式'];
const categoryPositions = new Map(categoryOrder.map((name, index) => [name, index]));

function localizedCopy(translations: Record<string, string> | undefined, locale: string, fallback: string): string {
  return brandProductCopy(
    translations?.[locale]?.trim() ||
    (locale === 'zh-TW' ? translations?.['zh-CN']?.trim() : undefined) ||
    translations?.[locale.split('-')[0]]?.trim() ||
    translations?.en?.trim() ||
    fallback,
  );
}

const catalog = '/api/v1/skills';
const legacy = '/api/skills-hub';
const skillID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const options = { redactErrorDetails: true, logLabel: catalog };

export function isAlbertSkillId(id: unknown): id is string {
  return typeof id === 'string' && skillID.test(id);
}

function display(skill: CatalogSkill): HubSkillInfoForDesktop {
  const locale = getResolvedMainLocale();
  return {
    slug: skill.id,
    displayName: localizedCopy(skill.name_i18n, locale, skill.name),
    description: localizedCopy(skill.description_i18n, locale, skill.description ?? ''),
    version: String(skill.revision),
    fileHash: skill.package_sha256,
    owner: { type: skill.ownership_type, slug: skill.user?.id ?? '', name: skill.user?.name ?? '' },
    publisher: skill.ownership_type === 'system' ? { name: BRAND_NAME } : undefined,
    visibility: skill.ownership_type === 'system' ? 'public' : 'shared',
    updatedAt: skill.updated_at ?? '',
    categories: skill.tags?.map(displayTag),
  };
}

type Session = Awaited<ReturnType<typeof getAlbertApiSession>>;

async function entries(session: Session, ids: string[]) {
  const valid = [...new Set(ids.filter(isAlbertSkillId))];
  if (!valid.length) return [];
  const result = await session.json<{ skills: CatalogSkill[] }>(catalog + '/catalog-entries', {
    ...options, method: 'POST', body: { ids: valid },
  });
  const allowed = new Set(valid);
  return result.skills.filter(skill => allowed.has(skill.id));
}

function missing() {
  return new ServerApiError('NOT_FOUND', 404, '技能不存在或没有访问权限');
}

export async function getAlbertSkillDownload(id: string, version?: string) {
  const session = await getAlbertApiSession();
  const [skill] = await entries(session, [id]);
  if (!skill) throw missing();
  if (version && version !== String(skill.revision)) {
    throw new ServerApiError('VERSION_RACE', 409, '技能已更新，请刷新后重试');
  }
  if (!/^[a-f0-9]{64}$/.test(skill.package_sha256)) throw missing();
  const url = session.origin + catalog + '/' + skill.id + '/package?sha256=' + skill.package_sha256;
  return {
    url, zipSha256: skill.package_sha256, fileSize: skill.package_size_bytes,
    version: String(skill.revision), authorId: skill.user?.id ?? '', session,
  };
}

export async function fetchAlbertSkillCatalog<T>(apiPath: string, opts: Omit<ApiFetchOptions, 'baseUrl'>): Promise<T> {
  const [pathname = '', searchParams] = apiPath.split('?', 2);
  if (!pathname.startsWith(legacy + '/')) throw missing();
  const path = pathname.slice(legacy.length);
  const query = new URLSearchParams(searchParams);
  const read = (opts.method ?? 'GET') === 'GET';
  const session = await getAlbertApiSession();
  if ((read && (path === '/skills' || path === '/users/published')) ||
      (!read && path === '/skills/list' && opts.method === 'POST')) {
    const params = new URLSearchParams({
      page: query.get('page') ?? '1', page_size: query.get('pageSize') ?? '24',
      owner: path === '/users/published' ? 'mine' : 'all', sort: 'updated_at',
    });
    const search = query.get('q');
    const category = query.get('category');
    if (search) params.set('q', search);
    if (category) params.set('tag_id', category);
    const response = await session.json<{ skills: CatalogSkill[]; total_count: number }>(
      catalog + '?' + params, options,
    );
    return { items: response.skills.map(display), total: response.total_count } as T;
  }
  if (read && path === '/categories') {
    const response = await session.json<{ tags: Tag[] }>(catalog + '/tags?owner=all', options);
    return response.tags.map(displayTag).sort((left, right) =>
      (categoryPositions.get(left.name) ?? categoryOrder.length) - (categoryPositions.get(right.name) ?? categoryOrder.length),
    ) as T;
  }
  if (!read && path === '/skills/batch-detail' && opts.method === 'POST') {
    const body = opts.body as { slugs?: string[] } | undefined;
    return { items: (await entries(session, Array.isArray(body?.slugs) ? body.slugs : [])).map(display) } as T;
  }
  const [, , id, action] = path.split('/');
  if (read && path.startsWith('/skills/') && isAlbertSkillId(id)) {
    if (action === 'files' || action === 'file') {
      const params = new URLSearchParams();
      const version = query.get('version');
      const filePath = query.get('path');
      if (version) params.set('version', version);
      if (action === 'file') {
        if (!filePath) throw missing();
        params.set('path', filePath);
      }
      return session.json<T>(catalog + '/' + id + '/preview?' + params, options);
    }
    if (!action || action === 'versions') {
      const [skill] = await entries(session, [id]);
      if (!skill) throw missing();
      const info = display(skill);
      return (action ? [{ version: info.version }] : info) as T;
    }
  }
  throw new ServerApiError('UNSUPPORTED_CAPABILITY', 0, '请在服务器后台管理技能发布');
}
