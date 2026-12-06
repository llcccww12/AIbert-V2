import {
  defaultEffortForCapabilities, PI_REASONING_EFFORTS, PROVIDER_MODEL_CATALOG,
  type Catalog, type CatalogModel, type Effort, type Provider,
} from '@aibert/model-providers';
import { getAlbertWorkspaceCatalog, type AlbertWorkspace } from './albertWorkspace.js';

const knownEfforts = new Map<string, readonly Effort[]>();
for (const rows of Object.values(PROVIDER_MODEL_CATALOG.providers)) {
  for (const row of rows) {
    const key = `${row.execution.pi.api}\n${row.id}`;
    const prior = knownEfforts.get(key);
    const declared = row.reasoning === true ? row.efforts ?? [] : [];
    knownEfforts.set(key, prior ? prior.filter(effort => declared.includes(effort)) : declared);
  }
}

/** Catalog rows can disagree across relays. Reuse only exact, common wire tiers. */
export function enterpriseModelEfforts(
  upstreamModel: string,
  protocol: 'openai-chat' | 'openai-responses',
): readonly Effort[] {
  const api = protocol === 'openai-chat' ? 'openai-completions' : 'openai-responses';
  return knownEfforts.get(`${api}\n${upstreamModel}`) ?? [];
}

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
    models: {
      ...provider.models,
      codex: models,
      'claude-code': models.map(model => withEnterpriseEfforts(model, effort => effort !== 'minimal' && effort !== 'ultra')),
      pi: models.map(model => withEnterpriseEfforts(model, effort => (PI_REASONING_EFFORTS as readonly Effort[]).includes(effort))),
    },
  }];
}

function withEnterpriseEfforts(model: CatalogModel, supported: (effort: Effort) => boolean): CatalogModel {
  const efforts = model.efforts.filter(supported);
  return {
    ...model,
    efforts,
    defaultEffort: model.defaultEffort && efforts.includes(model.defaultEffort)
      ? model.defaultEffort : defaultEffortForCapabilities(efforts),
  };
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
