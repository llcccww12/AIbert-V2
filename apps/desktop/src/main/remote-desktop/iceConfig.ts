import {
  REMOTE_DESKTOP_ICE_CONFIG_PATH,
  REMOTE_DESKTOP_ICE_CONFIG_TIMEOUT_MS,
  resolveDesktopIceServers,
} from '@aibert/device-link';
import { deviceLinkApiFetch } from '../device-link/deviceLinkApi.desktop.js';

import { ALBERT_DESKTOP_BRAND } from '@aibert/maker-shared/branding';

export function loadDesktopIceServers() {
  if (ALBERT_DESKTOP_BRAND) return Promise.resolve([]);
  return resolveDesktopIceServers(() =>
    // 自建中转不提供 TURN(返回 404),按既有逻辑退回公共 STUN。
    deviceLinkApiFetch(REMOTE_DESKTOP_ICE_CONFIG_PATH, {
      timeoutMs: REMOTE_DESKTOP_ICE_CONFIG_TIMEOUT_MS,
      cache: 'no-store',
      redactErrorDetails: true,
    }),
  );
}
