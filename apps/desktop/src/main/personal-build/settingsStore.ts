import { app } from 'electron';
import path from 'node:path';

import { desktopMakerLogger } from '../maker-host/logger-adapter.js';
import { createOverrideSettingsFile } from '../maker-host/override-settings-file.js';
import {
  DEFAULT_CINDY_MAKE_SETTINGS,
  type AIbertMakeSettings,
} from '../../shared/aibertMakeSettings.js';

const log = desktopMakerLogger.child('personal-build-settings-store');

function settingsFilePath(): string {
  return path.join(app.getPath('userData'), 'personal-build-settings.json');
}

function normalize(raw: unknown): AIbertMakeSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_CINDY_MAKE_SETTINGS };
  }
  // Retired 2026-10-01: Sync is the one place the personal version moves to a newer
  // official version, so a build always uses the source as Sync left it. A stored ON
  // from an older version is read as off.
  return { syncLatestBeforeBuild: false };
}

const store = createOverrideSettingsFile<AIbertMakeSettings>({
  filePath: settingsFilePath,
  defaults: DEFAULT_CINDY_MAKE_SETTINGS,
  normalize,
  log,
  label: 'personal-build',
});

export function readCindyMakeSettings(): AIbertMakeSettings {
  return store.read();
}

export function writeCindyMakeSyncLatestBeforeBuild(
  syncLatestBeforeBuild: boolean,
): AIbertMakeSettings {
  // An explicit OFF remains an override if the product default changes later.
  store.writePatch({ syncLatestBeforeBuild }, { preserveDefaults: true });
  log.info('Cindy Make build sync setting written', { syncLatestBeforeBuild });
  return store.read();
}

export function resetCindyMakeSettings(): AIbertMakeSettings {
  return store.reset();
}

export const __testing = { normalize };
