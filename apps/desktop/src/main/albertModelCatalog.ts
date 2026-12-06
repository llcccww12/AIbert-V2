import type { Catalog, CatalogModel, Provider } from '@aibert/model-providers';
import { getAlbertWorkspaceCatalog, type AlbertWorkspace } from './albertWorkspace.js';

/** The team directory currently admits OpenAI Chat Completions and Responses
 * entries. Claude Code translates Messages through the local bridge, while
 * Pi uses each model's declared OpenAI API through its authenticated proxy. */
function projectEnterpriseProvider(provider: Provider): Provider[] {
  const codex = provider.routing.codex;
  if (!codex || codex.disabled) return [];
  const models: CatalogModel[] = (provider.models.codex ?? []).filter(model => {
    const protocol = model.route?.wireProtocol ?? codex.wireProtocol ?? 'openai-responses';
    return !model.disabled && (protocol === 'openai-chat' || protocol === 'openai-responses');
  });
  if (!models.length) return [];
  return [{
    ...provider,
    agents: ['codex', 'claude-code', 'pi'],
    routing: { ...provider.routing, 'claude-code': { ...codex, wireProtocol: codex.wireProtocol ?? 'openai-responses' },
      pi: { ...codex, wireProtocol: codex.wireProtocol ?? 'openai-responses' } },
    models: { ...provider.models, codex: models, 'claude-code': models, pi: models },
  }];
}

const projections = new WeakMap<Provider[], Provider[]>();

export function projectAlbertModelProviders(providers: AlbertWorkspace['providers']): Provider[] {
  const existing = projections.get(providers);
  if (existing) return existing;
  const projected = providers.flatMap(projectEnterpriseProvider);
  projections.set(providers, projected);
  return projected;
}

type PersonalCatalogProjection = (readLocalCatalog: () => Catalog) => Catalog | undefined;
let personalCatalogProjection: PersonalCatalogProjection | undefined;

/** Desktop installs a projection; the shared catalog holder stays free of credential I/O. */
export function setAlbertPersonalCatalogProjection(projection: PersonalCatalogProjection): void {
  personalCatalogProjection = projection;
}

export function getAlbertModelCatalog(readLocalCatalog?: () => Catalog): Catalog {
  const catalog = getAlbertWorkspaceCatalog();
  const enterprise = projectAlbertModelProviders(catalog.providers);
  const personal = readLocalCatalog && personalCatalogProjection?.(readLocalCatalog);
  return personal ? { ...personal, providers: [...enterprise, ...personal.providers] }
    : { ...catalog, providers: enterprise };
}
