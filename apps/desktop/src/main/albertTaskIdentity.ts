import { createHash } from 'node:crypto';
import type { PiNativeProvidersResult } from '@aibert/maker-core';
import { ALBERT_SERVER_MODEL_PROVIDER_ID } from '../shared/albertServerUrl.js';

export const albertResourceId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const albertLocalTaskId = /^[a-zA-Z0-9_-]{1,128}$/;

export function backendTaskId(localId: string, deviceId: string): string {
  if (albertResourceId.test(localId)) return localId;
  const digest = createHash('sha256').update(`aibert-task\0${deviceId}\0${localId}`).digest();
  digest[6] = (digest[6]! & 0x0f) | 0x80;
  digest[8] = (digest[8]! & 0x3f) | 0x80;
  const hex = digest.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function attributeAlbertPiSession(
  result: PiNativeProvidersResult, sessionId: string, device: { origin: string; machineId: string },
): PiNativeProvidersResult {
  if (!albertLocalTaskId.test(sessionId)) return result;
  const taskId = backendTaskId(sessionId, device.machineId);
  return { ...result, providers: result.providers.map(provider => {
    if ((provider.sourceProviderId ?? provider.id) !== ALBERT_SERVER_MODEL_PROVIDER_ID) return provider;
    return { ...provider, models: provider.models.map(model => {
      const endpoint = (model.baseUrl ?? provider.baseUrl).replace(/\/$/, '');
      if (endpoint !== device.origin && endpoint !== device.origin + '/v1') return model;
      return { ...model, headers: { ...model.headers,
        'X-MAI-Session-ID': taskId, 'X-MAI-Session-Attribution': 'optional' } };
    }) };
  }) };
}
