import { isCanonicalBase64 } from '@aibert/maker-shared';
import type { McpUiDownloadFileRequest } from '@modelcontextprotocol/ext-apps';
import { safeDownloadName as appDownloadName, saveResponseToFile } from '../utils/saveResponseToFile.js';
export { appDownloadName };

export type AppDownloadContent = McpUiDownloadFileRequest['params']['contents'][number];
/** Save dialog is the user's confirmation. Only the Host can provide the destination. */
export async function saveAppDownload(input: {
  content: AppDownloadContent;
  showSaveDialog(name: string): Promise<string | null>;
  readGranted(uri: string): Promise<Response>;
  assertCurrent(): Promise<void>;
  signal: AbortSignal;
}): Promise<{ isError?: boolean }> {
  const check = async () => { input.signal.throwIfAborted(); await input.assertCurrent(); input.signal.throwIfAborted(); };
  await check();
  const content = input.content;
  // Recheck grants before presenting a dialog. No arbitrary external ResourceLink downloads.
  const name = appDownloadName(content.type === 'resource_link' ? content.name : content.resource.uri);
  const destination = await input.showSaveDialog(name);
  await check();
  if (!destination) return { isError: true };
  let response: Response;
  if (content.type === 'resource_link') response = await input.readGranted(content.uri);
  else {
    const resource = content.resource;
    if ('text' in resource) response = new Response(resource.text);
    else {
      if (!isCanonicalBase64(resource.blob)) throw new Error('MCP_APP_FILE_INVALID');
      response = new Response(Buffer.from(resource.blob, 'base64'));
    }
  }
  if (!response.ok) {
    try {
      await check();
      throw new Error('MCP_APP_FILE_UNAVAILABLE');
    } finally {
      await response.body?.cancel().catch(() => {});
    }
  }
  await saveResponseToFile(response, destination, check);
  return {};
}
