import { ipcMain } from 'electron';
import type { LogUploadSettingsPayload } from '../../shared/logUpload';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { throwIpcError } from '../utils/ipcValidate.js';

const settings: LogUploadSettingsPayload = {
  targetConfigured: false,
  privacyConsentAccepted: false,
  crashAutoUploadEnabled: false,
  crashAutoUploadCustomized: false,
  manualUploadAvailable: false,
  manualUploadConsentRequired: false,
};

// Shared desktop controls may read these settings. Diagnostic files remain local.
export function initLogUploadService(): void {
  for (const channel of ['settings-get', 'set-crash-auto', 'reset-crash-auto']) {
    ipcMain.handle(`log-upload:${channel}`, (event) => {
      assertTrustedAppRendererEvent(event);
      return settings;
    });
  }
  for (const channel of ['accept-manual-consent', 'upload-now']) {
    ipcMain.handle(`log-upload:${channel}`, (event) => {
      assertTrustedAppRendererEvent(event);
      return throwIpcError('LOG_UPLOAD_UNAVAILABLE', 'log upload is unavailable');
    });
  }
}

export function scheduleStartupBackfill(): void {}

export const uploadPerformanceTraceReport: typeof import('./index').uploadPerformanceTraceReport =
  async () => throwIpcError('LOG_UPLOAD_UNAVAILABLE', 'log upload is unavailable');
