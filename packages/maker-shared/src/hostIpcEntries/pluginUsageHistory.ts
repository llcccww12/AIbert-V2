import type { HostIpcEntry } from '../hostIpcRegistry.js';

export const PLUGIN_USAGE_HISTORY_IPC: readonly HostIpcEntry[] = [
  {
    channel: 'ghosts:usage-history', contractVersion: 1, nativeOnly: true,
    audience: ['local'], access: 'read', sender: 'trusted-app-renderer', params: [],
    result: { type: 'array', items: { type: 'object', properties: {
      subjectId: { type: 'string' }, ghostId: { type: 'string' }, displayName: { type: 'string' }, sourceKind: { type: 'string' },
    } } },
  },
  {
    channel: 'ghosts:usage-history-summary', contractVersion: 1, nativeOnly: true,
    audience: ['local'], access: 'read', sender: 'trusted-app-renderer', params: [{ type: 'string', maxLength: 36 }],
    result: { type: 'object', nullable: true, properties: {
      subjectId: { type: 'string' }, deviceName: { type: 'string' }, until: { type: 'number' },
      recordingStartedAt: { type: 'number' }, lastUsedAt: { type: 'number', nullable: true },
      totalCalls: { type: 'number' }, callsLast7Days: { type: 'number' },
      recentTasks: { type: 'array', maxItems: 3, items: { type: 'object', properties: {
        sessionId: { type: 'string' }, title: { type: 'string' }, lastUsedAt: { type: 'number' },
      } } },
    } },
  },
];
