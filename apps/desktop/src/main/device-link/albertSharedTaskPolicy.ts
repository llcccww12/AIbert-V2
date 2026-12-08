import { getAlbertApiSession } from '../albertApiClient.js';
import { getAlbertAccountScope, getAlbertTelemetryAuthorization } from '../albertLogin.js';
import { backendTaskId } from '../albertTaskIdentity.js';

/** Called only after the encrypted route has verified the guest's account and device. */
export async function checkAlbertSharedTaskAccess(sessionId: string, memberId: string): Promise<boolean> {
  const scope = getAlbertAccountScope();
  if (!scope) throw new Error('Enterprise shared task account unavailable');
  const grant = await getAlbertTelemetryAuthorization();
  if (!grant || scope !== getAlbertAccountScope()) throw new Error('Enterprise shared task device unavailable');
  const api = await getAlbertApiSession();
  if (scope !== getAlbertAccountScope() || api.origin !== grant.origin) throw new Error('Enterprise shared task account changed');

  const id = backendTaskId(sessionId, grant.machineId);
  const result = await api.json<{ allowed: boolean }>(
    `/api/v1/sessions/${id}/shared-task-access?${new URLSearchParams({ member_id: memberId })}`,
    { method: 'POST', headers: { 'X-MAI-Machine-ID': grant.machineId }, timeoutMs: 5_000,
      cache: 'no-store', logLabel: 'enterprise shared task access', redactErrorDetails: true },
  );
  if (scope !== getAlbertAccountScope() || typeof result?.allowed !== 'boolean') {
    throw new Error('Enterprise shared task authority unavailable');
  }
  return result.allowed;
}
