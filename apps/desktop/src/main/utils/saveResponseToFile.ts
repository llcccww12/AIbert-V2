import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { replaceFile } from './replaceFile.js';

export function safeDownloadName(value: string): string {
  const name = value.split(/[\\/]/).pop()?.replace(/[<>:"|?*\p{Cc}]/gu, '_').replace(/[. ]+$/, '').slice(0, 180) ?? '';
  return !name || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) ? 'download' : name;
}

export async function saveResponseToFile(
  response: Response, destination: string, check: () => Promise<void>, expectedBytes?: number,
): Promise<void> {
  const staging = path.join(path.dirname(destination), `.aibert-download-${randomUUID()}`);
  const reader = response.body?.getReader();
  try {
    await check();
    const file = await fs.open(staging, 'wx', 0o600);
    try {
      let bytesWritten = 0;
      while (reader) {
        await check();
        const next = await reader.read();
        if (next.done) break;
        await check();
        bytesWritten += next.value.byteLength;
        if (expectedBytes !== undefined && bytesWritten > expectedBytes) throw new Error('DOWNLOAD_SIZE_MISMATCH');
        await file.writeFile(next.value);
      }
      if (expectedBytes !== undefined && bytesWritten !== expectedBytes) throw new Error('DOWNLOAD_SIZE_MISMATCH');
      await file.sync();
    } finally { await file.close(); }
    await check();
    await replaceFile(staging, destination);
  } finally {
    await reader?.cancel().catch(() => {});
    reader?.releaseLock();
    await fs.rm(staging, { force: true });
  }
}
