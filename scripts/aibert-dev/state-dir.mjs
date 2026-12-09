import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function aibertDevStateDir() {
  const configured = process.env.AIBERT_DEV_STATE_DIR?.trim();
  if (configured) return resolve(configured);
  const current = join(tmpdir(), 'aibert-platform-dev');
  const previous = join(tmpdir(), 'aibert-aibert-platform-dev');
  return !existsSync(current) && existsSync(previous) ? previous : current;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(aibertDevStateDir());
}
