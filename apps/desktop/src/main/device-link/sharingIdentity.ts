import { ALBERT_DESKTOP_BRAND } from '@aibert/maker-shared/branding';
import * as legacy from '../authManager.js';
import { getAppCapabilities } from '../appCapabilities.js';
import { isAppSessionBoundaryPending } from '../appSessionState.js';
import { getAlbertSharingIdentity } from '../albertLogin.js';
export { getAccessToken, getRetiredDeviceIds } from '../authManager.js';

export const privateSharingIdentity = () => ALBERT_DESKTOP_BRAND ? getAlbertSharingIdentity() : null;
export function hasSameAccountDeviceLink(): boolean {
  return !isAppSessionBoundaryPending()
    && (ALBERT_DESKTOP_BRAND ? privateSharingIdentity() !== null : getAppCapabilities().canUseDeviceLink);
}

/** Private account machine IDs are UUIDs. Scoped invitation peers are not device-directory members. */
export function isAccountMachineId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
}

export const getCurrentUserId = () => ALBERT_DESKTOP_BRAND ? privateSharingIdentity()?.accountId ?? null : legacy.getCurrentUserId();
export const getDeviceId = () => privateSharingIdentity()?.machineId ?? legacy.getDeviceId();
export const getActiveAuthRealm = () => ALBERT_DESKTOP_BRAND ? 'global' as const : legacy.getActiveAuthRealm();
export const getAuthState = () => ALBERT_DESKTOP_BRAND ? {
  isAuthenticated: privateSharingIdentity() !== null, user: null,
} : legacy.getAuthState();
