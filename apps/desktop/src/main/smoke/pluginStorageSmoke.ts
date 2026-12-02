import fs from 'node:fs';
import path from 'node:path';

import { app } from 'electron';
import { CLIENT_ENDPOINT_KEYS, type ClientEndpointMap } from '@aibert/maker-shared/client-endpoints';
import type { VisiblePluginSummary } from '@aibert/plugin-protocol';

import {
  commitActiveAppSession,
  dataOwnerStorageKey,
} from '../appSessionState.js';
import { getGhostManager } from '../plugin-runtime/index.js';
import { PLUGIN_RUNTIME_DIR } from '../plugin-runtime/repoRoot.js';
import { resetClientEndpointsForTest } from '../clientEndpointsService.js';
import type { PluginMarketApi } from '../plugin-market/api.js';
import { PluginMarketLedger } from '../plugin-market/ledger.js';
import { PluginMarketService } from '../plugin-market/service.js';
import { MarketSourceStore } from '../plugin-market/sources/store.js';

const GHOST_ID = 'aibert-smoke-storage';
const PLUGIN_ID = `c${'f'.repeat(24)}`;

export interface PluginStorageSmokeResult {
  initialSignedOutCount: number;
  ownerGhostFound: boolean;
  ownerGhostDir: string | null;
  ledgerInstalledAfterEmptySnapshot: boolean;
  optOutAfterEmptySnapshot: boolean;
}

function endpointFixture(): ClientEndpointMap {
  const endpoints = Object.fromEntries(
    CLIENT_ENDPOINT_KEYS.map((key) => [key, '']),
  ) as ClientEndpointMap;
  endpoints.pluginApiBaseUrl = 'https://plugin-smoke.invalid';
  return endpoints;
}

function pluginSummary(): VisiblePluginSummary {
  return {
    id: PLUGIN_ID,
    ghostId: GHOST_ID,
    name: 'Plugin storage smoke',
    description: 'Packaged smoke fixture',
    author: 'AIbert',
    scope: 'public',
    organizationId: null,
    defaultInstall: false,
    currentRelease: {
      id: 'release-smoke-1',
      version: '1.0.0',
      sha256: 'a'.repeat(64),
      sizeBytes: 1,
      publishedAt: '2026-08-09T00:00:00.000Z',
      icon: null,
    },
  };
}

/**
 * Packaged-process black-box fixture for the plugin storage startup boundary.
 * This function is called only by the explicit `--smoke-plugin-storage` path.
 */
export async function runPluginStorageSmoke(ownerId: string): Promise<PluginStorageSmokeResult> {
  const manager = getGhostManager();
  const initialSignedOutCount = manager.list().length;
  const ownerRoot = path.join(
    app.getPath('userData'),
    'owners',
    dataOwnerStorageKey(ownerId),
  );
  const ghostDir = path.join(ownerRoot, PLUGIN_RUNTIME_DIR, GHOST_ID);
  const marketDir = path.join(ownerRoot, 'plugin-market');
  const ledgerPath = path.join(marketDir, 'ledger.v1.json');
  fs.mkdirSync(ghostDir, { recursive: true });
  fs.mkdirSync(marketDir, { recursive: true });
  fs.writeFileSync(
    path.join(ghostDir, 'ghost.json'),
    `${JSON.stringify({
      schemaVersion: 3,
      minHostVersion: '0.1.61',
      id: GHOST_ID,
      name: 'Plugin storage smoke',
      description: 'Packaged smoke fixture',
      author: 'AIbert',
      version: '1.0.0',
      kind: 'chip',
      entry: 'main.js',
      notify: true,
    })}\n`,
  );
  fs.writeFileSync(path.join(ghostDir, 'main.js'), '// packaged plugin storage smoke\n');

  const ledger = new PluginMarketLedger(ledgerPath);
  ledger.upsertInstallation({
    pluginId: PLUGIN_ID,
    ghostId: GHOST_ID,
    releaseId: 'release-smoke-1',
    version: '1.0.0',
    sha256: 'a'.repeat(64),
    scope: 'public',
    organizationId: null,
    source: 'market',
    installed: true,
    updatedAt: '2026-08-09T00:00:00.000Z',
  });

  commitActiveAppSession('cloud', ownerId);
  const ownerGhost = manager.list().find((ghost) => ghost.manifest.id === GHOST_ID) ?? null;

  // A passive snapshot must not translate temporary absence into an uninstall.
  fs.renameSync(ghostDir, path.join(ownerRoot, PLUGIN_RUNTIME_DIR, `.${GHOST_ID}-hidden`));
  resetClientEndpointsForTest(endpointFixture());
  const api = {
    listAll: async () => ({ plugins: [pluginSummary()], removals: [] }),
  } as unknown as PluginMarketApi;
  const service = new PluginMarketService(
    api,
    ledger,
    new MarketSourceStore(path.join(marketDir, 'sources.v1.json')),
  );
  await service.snapshot();
  const record = ledger.installationForGhost(GHOST_ID);

  return {
    initialSignedOutCount,
    ownerGhostFound: ownerGhost !== null,
    ownerGhostDir: ownerGhost?.dir ?? null,
    ledgerInstalledAfterEmptySnapshot: record?.installed === true,
    optOutAfterEmptySnapshot: ledger.isDefaultInstallSuppressed(ownerId, PLUGIN_ID),
  };
}
