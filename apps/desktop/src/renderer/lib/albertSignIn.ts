import { extractIpcError } from '@/utils/ipcError';

export function albertSignInErrorKey(error: unknown) {
  return extractIpcError(error)?.code === 'CONNECTION_TIMEOUT'
    ? 'login.albertDevTimedOut' : 'login.albertDevFailed';
}
