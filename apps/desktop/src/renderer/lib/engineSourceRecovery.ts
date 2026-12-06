import { connectedProvidersForAgent, type AgentKind, type ProviderView } from '@aibert/model-providers';
import type { TFunction } from 'i18next';

import { ENGINE_TITLE_KEYS } from './agentVendors';
import { providerDisplayName } from './providerDisplayName';

export function engineSourceMismatchCopy(
  providers: ProviderView[],
  engine: AgentKind,
  t: TFunction,
  includeSuspended = false,
): { title: string; description: string } | null {
  if (connectedProvidersForAgent(providers, engine, { includeSuspended }).length > 0) return null;

  const otherSources = new Map<string, ProviderView>();
  for (const otherEngine of Object.keys(ENGINE_TITLE_KEYS) as AgentKind[]) {
    if (otherEngine === engine) continue;
    for (const provider of connectedProvidersForAgent(providers, otherEngine, { includeSuspended })) {
      otherSources.set(provider.id, provider);
    }
  }
  if (otherSources.size === 0) return null;

  const sourceNames = [...otherSources.values()].map((provider) => providerDisplayName(provider, t));
  const engineName = t(ENGINE_TITLE_KEYS[engine]);
  return {
    title: t('newChat.noProvider.engineMismatchTitle', { engine: engineName }),
    description: t('newChat.noProvider.engineMismatchDescription', {
      engine: engineName,
      providers: sourceNames.join(', '),
    }),
  };
}
