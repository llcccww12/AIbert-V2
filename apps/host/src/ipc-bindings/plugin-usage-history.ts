import { hostname } from 'node:os';
import { getCurrentDbClientSnapshot } from '../../../desktop/src/main/localDb/client/current.js';
import {
  readUsageHistory, readUsageHistorySummary, usageHistoryId, type PluginUsageHistoryItem,
} from '../../../desktop/src/main/plugin-usage/historyReadCore.js';
import { throwIpcError } from '../../../desktop/src/main/utils/ipcValidate.js';
import type { PluginUsageSummary } from '../../../desktop/src/shared/pluginUsage.js';
import type { HostIpcBinding, HostIpcResultFields, ResultFields } from './index.js';

export const PLUGIN_USAGE_HISTORY_RESULT_FIELDS: HostIpcResultFields = {
  'ghosts:usage-history': {
    'result[]': { subjectId: 'required', ghostId: 'required', displayName: 'required', sourceKind: 'required' } satisfies ResultFields<PluginUsageHistoryItem>,
  },
  'ghosts:usage-history-summary': {
    result: {
      subjectId: 'required', deviceName: 'required', until: 'required', recordingStartedAt: 'required',
      lastUsedAt: 'required', totalCalls: 'required', callsLast7Days: 'required', recentTasks: 'required',
    } satisfies ResultFields<PluginUsageSummary>,
    'result.recentTasks[]': { sessionId: 'required', title: 'required', lastUsedAt: 'required' } satisfies ResultFields<PluginUsageSummary['recentTasks'][number]>,
  },
};

async function readCurrentUsage<T>(ownerId: string | null, read: (client: NonNullable<ReturnType<typeof getCurrentDbClientSnapshot>>['client']) => Promise<T>): Promise<T> {
  const snapshot = getCurrentDbClientSnapshot();
  if (!snapshot || !ownerId || snapshot.userId !== ownerId) throwIpcError('PRECONDITION_FAILED', 'Plugin usage unavailable');
  const result = await read(snapshot.client);
  if (getCurrentDbClientSnapshot() !== snapshot) throwIpcError('OWNER_CHANGED', 'Plugin usage account changed');
  return result;
}

export function pluginUsageHistoryIpcBindings(): Record<string, HostIpcBinding> {
  return {
    'ghosts:usage-history': (_args, owner) => readCurrentUsage(owner.dataOwnerId, readUsageHistory),
    'ghosts:usage-history-summary': ([id], owner) => {
      const subjectId = usageHistoryId(id);
      return readCurrentUsage(owner.dataOwnerId, client => readUsageHistorySummary(client, subjectId, hostname(), Date.now()));
    },
  };
}
