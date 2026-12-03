import { createHash } from 'node:crypto';

import { isDepartmentPluginIconUrl } from '../../shared/pluginMarket.js';
import { getAlbertApiSession } from '../albertApiClient.js';
import { requestResponse } from '../downloader/http.js';
import { privatePluginMarket } from './endpoint.js';
import { pluginObjectUrlAllowed, pluginObjectUrlOptions } from './objectUrlPolicy.js';

const MAX_ICON_BYTES = 512 * 1024;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const MAX_ACTIVE = 6;
const MAX_WAITING = 64;
let active = 0;
const waiting: Array<() => void> = [];

async function acquireReadSlot(): Promise<boolean> {
  if (active < MAX_ACTIVE) {
    active++;
    return true;
  }
  if (waiting.length >= MAX_WAITING) return false;
  await new Promise<void>((resolve) => waiting.push(resolve));
  return true;
}

async function readIconBytes(response: Response): Promise<Buffer | undefined> {
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_ICON_BYTES) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
    return size === 0 ? undefined : Buffer.concat(chunks, size);
  } finally {
    reader.releaseLock();
  }
}

export async function readDepartmentPluginIcon(source: string): Promise<string | undefined> {
  if (!privatePluginMarket || source.length > 2048 ||
      !pluginObjectUrlAllowed(source, pluginObjectUrlOptions())) return undefined;
  const url = new URL(source);
  const digest = url.searchParams.get('sha256') ?? '';
  const mime = url.searchParams.get('mime') ?? '';
  if (!isDepartmentPluginIconUrl(url) || !/^[a-f0-9]{64}$/.test(digest) || !IMAGE_TYPES.has(mime)) return undefined;

  // Bind queued work to the account and origin that were active when it was requested.
  const session = await getAlbertApiSession();
  if (url.origin !== session.origin || !(await acquireReadSlot())) return undefined;
  try {
    const response = await requestResponse(url.href, {
      headers: session.authorize(),
      signal: AbortSignal.timeout(8_000),
      redirect: 'error',
    });
    if (response.status !== 200 || response.headers.get('content-type') !== mime) {
      await response.body?.cancel();
      return undefined;
    }
    const bytes = await readIconBytes(response);
    session.assertCurrent();
    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== digest) return undefined;
    return `data:${mime};base64,${bytes.toString('base64')}`;
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}
