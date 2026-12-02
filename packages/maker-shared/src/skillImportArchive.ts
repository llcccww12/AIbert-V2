const SKILL_MD_NAMES = new Set(['SKILL.md', 'skill.md']);

export function isSkillMdFileName(fileName: string): boolean {
  return SKILL_MD_NAMES.has(fileName);
}

export function classifyImportSourcePath(
  filePath: string,
): { kind: 'md' | 'zip' } | { error: string } {
  const base = filePath.replace(/\\/g, '/').split('/').pop() ?? '';
  const lower = base.toLowerCase();
  if (lower.endsWith('.zip')) {
    return { kind: 'zip' };
  }
  if (lower === 'skill.md') {
    return { kind: 'md' };
  }
  if (lower.endsWith('.md')) {
    return { error: '单独导入时文件名须为 SKILL.md' };
  }
  return { error: '仅支持 .zip 压缩包或 SKILL.md 文件' };
}

export function findZipSkillManifestPaths(entryNames: readonly string[]): string[] {
  const skillMdPaths: string[] = [];
  for (const raw of entryNames) {
    const name = raw.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!name || name.endsWith('/')) continue;
    if (name.startsWith('__MACOSX/')) continue;
    const base = name.includes('/') ? name.slice(name.lastIndexOf('/') + 1) : name;
    if (isSkillMdFileName(base)) {
      skillMdPaths.push(name);
    }
  }
  return skillMdPaths;
}

/** Strip packageRoot prefix from a zip entry path; null if outside package. */
export function relativizeZipEntry(entryName: string, packageRoot: string): string | null {
  const name = entryName.replace(/\\/g, '/').replace(/^\/+/, '');
  if (name.startsWith('__MACOSX/')) return null;
  if (!packageRoot) return name;
  if (!name.startsWith(packageRoot)) return null;
  return name.slice(packageRoot.length);
}

/**
 * Running total of declared uncompressed sizes. Returns false as soon as the
 * budget is exceeded (used to reject zip bombs before inflate).
 */
export function fitsUncompressedBudget(
  sizes: ReadonlyArray<number>,
  maxTotal: number,
): boolean {
  let total = 0;
  for (const size of sizes) {
    if (!Number.isFinite(size) || size < 0) return false;
    total += size;
    if (total > maxTotal) return false;
  }
  return true;
}

export function getDeclaredUncompressedSize(entry: object): number | null {
  const raw = (entry as { _data?: { uncompressedSize?: unknown } })._data?.uncompressedSize;
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : null;
}

type ZipEntryStream = {
  on(event: 'data', callback: (chunk: Uint8Array) => void): ZipEntryStream;
  on(event: 'error', callback: (error: Error) => void): ZipEntryStream;
  on(event: 'end', callback: () => void): ZipEntryStream;
  pause(): ZipEntryStream;
  resume(): ZipEntryStream;
};

/** Bound inflated bytes before either host materializes an entry. */
export async function readZipEntryLimited(entry: object, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const limitError = () => new RangeError(`zip entry 解压后大小超过上限：${maxBytes} bytes`);
  const declared = getDeclaredUncompressedSize(entry);
  if (declared != null && declared > maxBytes) throw limitError();

  // JSZip implements this streaming API in Node and browsers but omits it from its types.
  const stream = (entry as { internalStream(type: 'uint8array'): ZipEntryStream }).internalStream('uint8array');
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    stream.on('data', (chunk) => {
      total += chunk.byteLength;
      if (total > maxBytes) {
        stream.pause();
        reject(limitError());
        return;
      }
      chunks.push(chunk);
    }).on('error', reject).on('end', () => {
      if (total > maxBytes) return;
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      resolve(bytes);
    }).resume();
  });
}
