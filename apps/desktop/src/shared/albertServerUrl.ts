import { isCindyServiceUrl } from './aibertServiceUrl';

export const DEFAULT_ALBERT_SERVER_URL = 'https://cac.century-albert.com:5173/';
export const ALBERT_SERVER_MODEL_PROVIDER_ID = 'aibertai-dev';

/** Root URL of an AIbert deployment. Plain HTTP is limited to local networks. */
export function parseAlbertServerUrl(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const value = input.trim();
  if (value.length > 2048 || !/^https?:\/\/[^/?#@\\\s]+\/?$/i.test(value)) return null;

  try {
    const url = new URL(value);
    if (url.username || url.password || url.hostname === '' || isCindyServiceUrl(url)) return null;
    if (url.protocol === 'https:') return url.origin;

    const host = url.hostname;
    const local = host === 'localhost' || host.endsWith('.localhost') || host === '[::1]';
    const privateIpv4 = /^(?:127\.\d+|10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(host);
    return local || privateIpv4 ? url.origin : null;
  } catch {
    return null;
  }
}
