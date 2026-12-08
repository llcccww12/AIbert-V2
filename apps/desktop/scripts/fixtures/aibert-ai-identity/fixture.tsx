import { mountPage, subscription, forbid } from '../../ui-page/harness';
import { ProvidersSection } from '../../../src/renderer/components/settings/ProvidersSection';
import { setScenario } from './state';
import type { ModelPriceOverrideTarget } from '../../../src/shared/modelPriceOverride';

void mountPage({
  route: '/settings?tab=providers',
  host: {
    refreshAlbertModels: async () => 1,
    getAlbertPoints: async () => ({ available: 9977, quota: 10000, today: 23, resetsAtMs: 1797177600000, fetchedAtMs: 1796601600000 }),
    maker: {
      scanLocalCli: async () => ({ detections: [] }),
      requestProviderModelsAutoRefresh: async () => ({ ok: true }),
      onProvidersChanged: subscription('providersChanged'),
      getModelContextLimit: async () => ({ limit: 272000, isCustomized: false }),
      getModelImageInputOverride: async () => ({ value: null, mixed: false }),
      getModelPriceOverride: async (target: ModelPriceOverrideTarget) => ({
        target, editable: false, reference: null, effective: null, override: null,
        conflict: false, allowedCurrencies: ['USD'], registryUpdatedAt: null,
      }),
      getCapabilities: async () => ({ availableModels: [], effortLevels: [], permissionModes: [] }),
      setProviderOrder: forbid('setProviderOrder'),
    },
    modelAccess: { retry: forbid('retry'), rotate: forbid('rotate') },
  },
  render: ctx => {
    setScenario(ctx.case);
    return <main className="h-screen p-4"><ProvidersSection /></main>;
  },
});
