import { ipcMain } from 'electron';
import {
  CLIENT_ENDPOINT_KEYS,
  type ClientEndpointKey,
  type ClientEndpointMap,
  type ClientEndpointRegion,
} from '@aibert/maker-shared/client-endpoints';

// Private login reads the configured server directly. Shared callers see an
// empty map for upstream cloud services.
const emptyEndpoints = Object.freeze(
  Object.fromEntries(CLIENT_ENDPOINT_KEYS.map((key) => [key, ''])) as ClientEndpointMap,
);
let endpoints: Readonly<ClientEndpointMap> = emptyEndpoints;

export async function initClientEndpoints(): Promise<boolean> {
  return true;
}

export function getClientEndpoint(key: ClientEndpointKey): string {
  return endpoints[key];
}

export { getClientEndpoint as getBuildClientEndpoint };

export function getClientEndpointForRealm(_region: ClientEndpointRegion, key: ClientEndpointKey): string {
  return getClientEndpoint(key);
}

export function getClientEndpointRealmConfig(): ReturnType<typeof import('./clientEndpointsService').getClientEndpointRealmConfig> {
  return {
    buildRegion: import.meta.env.VITE_AIBERT_AUTH_REGION === 'global' ? 'global' : 'cn',
    crossRealmOrgLoginEnabled: false,
    realmManifestBaseUrls: { cn: '', global: '' },
  };
}

export async function loadClientEndpointsForRealm(_region: ClientEndpointRegion): Promise<ClientEndpointMap> {
  return { ...endpoints };
}

export function isCloudInstanceServiceConfigured(): boolean {
  return false;
}

export function activateClientEndpointRealm(_region: ClientEndpointRegion): void {}
export function resetClientEndpointRealm(): void {}

export function registerClientEndpointsIpc(): void {
  ipcMain.on('client-endpoints:get-sync', (event) => {
    event.returnValue = { ...endpoints };
  });
}

/** Only the packaged plugin-storage smoke calls this in its isolated process. */
export function resetClientEndpointsForTest(fixture?: ClientEndpointMap): void {
  endpoints = fixture ?? emptyEndpoints;
}
