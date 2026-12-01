import { ALBERT_DESKTOP_BRAND } from '@cindy/maker-shared/branding';
import * as legacy from '../authManager.js';
import { getAlbertSharingIdentity } from '../albertLogin.js';
export { getAccessToken, getRetiredDeviceIds } from '../authManager.js';

export const privateSharingIdentity = () => ALBERT_DESKTOP_BRAND ? getAlbertSharingIdentity() : null;
export const getCurrentUserId = () => ALBERT_DESKTOP_BRAND ? privateSharingIdentity()?.accountId ?? null : legacy.getCurrentUserId();
export const getDeviceId = () => privateSharingIdentity()?.machineId ?? legacy.getDeviceId();
export const getActiveAuthRealm = () => ALBERT_DESKTOP_BRAND ? 'global' as const : legacy.getActiveAuthRealm();
export const getAuthState = () => ALBERT_DESKTOP_BRAND ? {
  isAuthenticated: privateSharingIdentity() !== null, user: null,
} : legacy.getAuthState();
