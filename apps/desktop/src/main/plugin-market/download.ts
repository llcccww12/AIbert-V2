import { PLUGIN_MEMBER_UPLOAD_MAX_ARCHIVE_BYTES } from '@aibert/plugin-protocol';
import { download, DownloadError, type DownloadOptions } from '../downloader/index.js';
import { createIpcError } from '../../shared/ipc-errors.js';
import { pluginObjectUrlAllowed, pluginObjectUrlOptions } from './objectUrlPolicy.js';
import { privatePluginMarket } from './endpoint.js';

async function departmentRequest(url: string): Promise<DownloadOptions['request']> {
  const target = new URL(url);
  const [{ getAlbertApiSession }, { requestResponse }] = await Promise.all([
    import('../albertApiClient.js'),
    import('../downloader/http.js'),
  ]);
  const session = await getAlbertApiSession();
  if (target.origin !== session.origin) {
    throw createIpcError('GHOST_DOWNLOAD_FAILED', 'Department plugin must be downloaded from the signed-in server');
  }
  return async (candidate, init) => {
    if (new URL(candidate).href !== target.href) {
      throw createIpcError('GHOST_DOWNLOAD_FAILED', 'Department plugin download address changed');
    }
    return { response: await requestResponse(candidate, {
      ...init, headers: session.authorize(init.headers), redirect: 'error',
    }) };
  };
}

/** Plugin policy only; transport, timeouts, byte limits and hashing are shared. */
export async function downloadVerifiedPlugin(
  url: string,
  expected: { sizeBytes: number; sha256: string },
  targetPath: string,
  /** Display-only progress callbacks; they never change how the package is fetched or checked. */
  progress?: Pick<DownloadOptions, 'onProgress' | 'onRetry' | 'onVerifying'>,
): Promise<void> {
  if (
    !Number.isSafeInteger(expected.sizeBytes) ||
    expected.sizeBytes <= 0 ||
    expected.sizeBytes > PLUGIN_MEMBER_UPLOAD_MAX_ARCHIVE_BYTES ||
    !/^[a-f0-9]{64}$/i.test(expected.sha256)
  ) {
    throw createIpcError('GHOST_FILE_INVALID', 'Plugin Release size or SHA-256 is invalid');
  }
  try {
    const urlOptions = pluginObjectUrlOptions();
    let request: DownloadOptions['request'];
    if (privatePluginMarket && pluginObjectUrlAllowed(url, urlOptions)) {
      const object = new URL(url);
      if (object.pathname === '/api/public/v1/plugin-object' && object.searchParams.get('kind') === 'department') {
        request = await departmentRequest(url);
      }
    }
    await download({
      url,
      isUrlAllowed: (candidate) => pluginObjectUrlAllowed(candidate, urlOptions),
      targetPath,
      sha256: expected.sha256,
      expectedSize: expected.sizeBytes,
      maxBytes: PLUGIN_MEMBER_UPLOAD_MAX_ARCHIVE_BYTES,
      redirect: 'error',
      request,
      resume: false,
      existingTarget: 'error',
      // Up to 3 tries within the same total budget (user decision 2026-11-17).
      retry: { maxAttempts: 3 },
      timeout: { connectMs: 60_000, idleMs: 60_000, totalMs: 120_000 },
      ...progress,
    });
  } catch (error) {
    if (error instanceof DownloadError) {
      if (error.code === 'EXISTS')
        throw Object.assign(new Error('Download target already exists'), { code: 'EEXIST' });
      if (error.code === 'TIMEOUT')
        throw createIpcError('GHOST_DOWNLOAD_TIMEOUT', 'Plugin download timed out');
      if (error.code === 'SIZE')
        throw createIpcError(
          'GHOST_FILE_INVALID',
          'Plugin 下载字节数或 Content-Length 与 Release 不一致，可能超过声明大小',
        );
      if (error.code === 'CHECKSUM')
        throw createIpcError('GHOST_FILE_INVALID', 'Plugin 下载 SHA-256 校验失败');
    }
    throw createIpcError('GHOST_DOWNLOAD_FAILED', 'Plugin download failed');
  }
}
