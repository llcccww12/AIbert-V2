import { MemoryRouter } from 'react-router-dom';
import { mountPage } from '../../ui-page/harness';
import { UsageTaskTable } from '../../../src/renderer/components/settings/usage/UsageTaskTable';
import { UsageModelTable } from '../../../src/renderer/components/settings/usage/UsageBreakdownTables';
import { beginProvidersRefresh, commitProvidersSnapshot } from '../../../src/renderer/lib/providersSnapshotStore';
import { ALBERT_SERVER_MODEL_PROVIDER_ID } from '../../../src/shared/albertServerUrl';
import type { ProviderView } from '@aibert/model-providers';

const modelId = '00000000-0000-4000-8000-000000000033';
const modelKey = `pi ${modelId}`;
const providerId = ALBERT_SERVER_MODEL_PROVIDER_ID;

void mountPage({
  render: ({ case: scenario }) => {
    const enterprise = scenario === 'enterprise-model';
    if (enterprise) {
      const refresh = beginProvidersRefresh();
      commitProvidersSnapshot(refresh, {
        dataOwnerId: refresh.owner.dataOwnerId,
        ownerGeneration: 0,
        providerOrder: [providerId],
        providers: [{ id: providerId, name: 'AIbert', models: {
          pi: [{ id: modelId, name: 'DeepSeek-V4-Flash' }],
        } } as ProviderView],
      });
    }
    return (
      <MemoryRouter>
        <main className="mx-auto w-full max-w-[1000px] p-4">
          {enterprise ? (
            <div className="mb-10">
              <UsageModelTable rangeLabel="30d" colorOrder={[modelKey]} rows={[{
                key: modelKey, agentKind: 'pi', model: modelId, tokens: 123456, share: 1,
                inputTokens: 122456, outputTokens: 1000, cacheReadTokens: 0, cacheCreateTokens: 0, cacheHitRate: 0,
              }]} />
            </div>
          ) : null}
          <UsageTaskTable rangeLabel="2026-10-24" rows={[{
            taskKey: 'local:model-switch', deviceId: 'local', sessionId: 'model-switch',
            title: 'Model switch fixture', model: enterprise ? modelId : 'gpt-6.1-sol',
            providerId: enterprise ? providerId : 'openai',
            tokens: 123456, contextTokens: 0, contextWindow: 0, lastActiveAt: 0,
          }]} />
        </main>
      </MemoryRouter>
    );
  },
});
