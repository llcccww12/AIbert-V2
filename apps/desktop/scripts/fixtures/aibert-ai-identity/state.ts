import { ALBERT_SERVER_MODEL_PROVIDER_ID } from '../../../src/shared/albertServerUrl';
import type { ProviderView } from '@aibert/model-providers';
import i18n from '../../../src/renderer/i18n';
import { cindyAiAccountName, cindyAiAccountLogoKind } from '../../../src/shared/aibertAiPresentation';

// Stubbed hooks are separate modules; share only this public fixture selector.
const fixtureState = globalThis as typeof globalThis & { __cindyAiScenario?: string };
export const setScenario = (value: string) => { fixtureState.__cindyAiScenario = value === 'default' ? 'personal' : value; };
const user = () => fixtureState.__cindyAiScenario === 'personal'
  ? { membershipKind: 'personal' as const, orgSlug: null, orgName: null }
  : { membershipKind: 'org' as const, orgSlug: fixtureState.__cindyAiScenario === 'xd' ? 'xd' : 'example', orgName: 'Example International Game Studio' };

const isEnterprise = () => fixtureState.__cindyAiScenario === 'enterprise-points';
export const useAuth = () => ({
  mode: isEnterprise() ? 'local' : 'cloud',
  dataOwnerId: 'fixture', dataOwnerGeneration: 1, user: isEnterprise() ? null : user(),
  albertProfile: isEnterprise() ? { id: 'fixture-member', name: 'Fixture Member' } : null,
});
export const useOptionalAuthDeviceId = () => 'fixture-device';
export const useOptionalAuthUser = () => user();
export const useOptionalDataOwnerGeneration = () => 1;
export const useProviders = () => ({
  providers: isEnterprise() ? [{
    id: ALBERT_SERVER_MODEL_PROVIDER_ID, name: 'AIbert', source: 'user',
    agents: ['pi'], auth: { method: 'apiKey' }, connected: true,
    routing: { pi: { baseUrl: 'https://enterprise.example.test/v1' } },
    models: { pi: [{
      id: '00000000-0000-4000-8000-000000000001', name: 'DeepSeek-V4-Flash', icon: 'deepseek',
      userModelConfig: { id: '00000000-0000-4000-8000-000000000001', name: 'DeepSeek-V4-Flash', upstreamModelId: 'deepseek-v4-flash' },
      group: 'custom', contextWindow: 128000, efforts: ['low', 'high'], defaultEffort: 'low',
    }] },
  } as ProviderView] : [{
    id: 'xd', name: cindyAiAccountName(user(), key => i18n.t(key)), source: 'builtin',
    logoKind: cindyAiAccountLogoKind(user()),
    agents: ['codex'], auth: { method: 'managed' }, routing: { codex: {} }, connected: true,
    models: { codex: [{ id: 'auto', name: 'Auto', group: 'gpt', contextWindow: 272000, efforts: [] }] },
  } as ProviderView],
  providerOrder: [isEnterprise() ? ALBERT_SERVER_MODEL_PROVIDER_ID : 'xd'], ownerGeneration: 1, loading: false, refetch: async () => true,
});
export const useApiKey = () => ({ key: 'fixture-key', hasSavedKey: true, clearKey: async () => true });
export const useModelAccessStatus = () => ({ state: 'ok', source: 'server', accountTier: null, endpoint: null });
export const useModelAccessCreditUsageResult = () => ({ usage: null, loading: false, refresh: async () => {} });
export const useClaudeAccountUsageResult = () => ({ usage: null, unlimited: true, loading: false, refresh: async () => {} });
export const useXdAssetPrimaryAction = () => null;
export const isChatGptConnectionConnected = () => false;
export const useCodexAuth = () => ({ state: { kind: 'unauthenticated' }, recoveryCheck: 'idle', refresh: async () => {} });
