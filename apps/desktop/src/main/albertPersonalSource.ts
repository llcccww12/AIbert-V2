import { isClaudeSubscriptionProvider, isOpenAiSubscriptionProvider, type Provider } from '@aibert/model-providers';
import { allowsAlbertPersonalSubscriptions } from './albertSubscriptionPolicyState.js';
import { getActiveCatalog } from './maker-host/active-catalog.js';
import { resolveSubscriptionPoolProvider } from './subscription-accounts/placement.js';
import { apiKeyPoolMembers } from './subscription-accounts/apiKeyMembers.js';

/** Only the app's native subscription connections can consume this permission. */
export function isAlbertPersonalSubscriptionSource(provider: Provider | undefined): provider is Provider {
  if (!provider || provider.source !== 'builtin') return false;
  if (isClaudeSubscriptionProvider(provider)) {
    return provider.id === 'anthropic' || provider.subscriptionPool === 'anthropic';
  }
  // The existing OpenAI pool can lease either OAuth or API-key members. Until
  // a pool is OAuth-only, it is not a subscription-only execution route.
  return isOpenAiSubscriptionProvider(provider) &&
    (provider.id === 'openai' || provider.subscriptionPool === 'openai') &&
    apiKeyPoolMembers(provider.id).length === 0;
}

export function projectAlbertPersonalSubscriptionSource<T extends Provider>(provider: T): T[] {
  if (!isAlbertPersonalSubscriptionSource(provider)) return [];
  const agents = provider.agents.filter(agent => isOpenAiSubscriptionProvider(provider)
    ? agent === 'codex' || agent === 'pi' : agent === 'claude-code');
  return [{
    ...provider,
    agents,
    models: Object.fromEntries(agents.map(agent => [agent, provider.models[agent]])),
    routing: Object.fromEntries(agents.map(agent => [agent, provider.routing[agent]])),
  }];
}

export function isKnownAlbertPersonalSubscriptionId(providerId: string): boolean {
  if (providerId === 'openai' || providerId === 'anthropic') return true;
  const route = resolveSubscriptionPoolProvider(providerId);
  return Boolean(route?.created && !route.apiKey);
}

export function canUseAlbertPersonalSubscriptionRoute(providerId: string): boolean {
  return allowsAlbertPersonalSubscriptions() && isAlbertPersonalSubscriptionSource(
    getActiveCatalog().providers.find(provider => provider.id === providerId),
  );
}
