import { validateBotAvatarBuffer } from './botAvatarBytes.js';
export { decodeBotAvatarImage, validateBotAvatarBuffer } from './botAvatarBytes.js';
import path from 'node:path';
import { app } from 'electron';
import { writeBlob } from '../../local-media/blobStore.desktop.js';
import { recordBlob, type LedgerDb } from '../../local-media/ledger.js';
import { toSdrAvatarImage } from '../../hdrAvatarToSdr.js';

import { BOT_AVATAR_MAX_BYTES } from '../../../shared/botAvatarValue.js';
export { BOT_AVATAR_MAX_BYTES };
/**
 * Shared upload/migration ingress; the caller atomically attaches the returned blob to the profile.
 * HDR uploads (local picker, phone, import) are stored as real SDR bytes; SDR bytes are unchanged.
 */
export async function storeTeammateAvatarImage(
  image: { buffer: Buffer; mimeType: string },
  db: LedgerDb,
  assertCurrent: () => void,
) {
  assertCurrent();
  validateBotAvatarBuffer(image.buffer);
  const sdr = await toSdrAvatarImage(image);
  assertCurrent();
  const written = await writeBlob({ buffer: sdr.buffer, mimeType: validateBotAvatarBuffer(sdr.buffer) });
  assertCurrent();
  await recordBlob({ hash: written.hash, ext: written.ext, mimeType: written.mimeType, bytes: written.bytes, isCache: false }, db);
  assertCurrent();
  return written;
}

/** Reads the bundled AIbert portraits from either the development or packaged resources. */
export async function readDefaultTeammatePortrait(index: number): Promise<{ buffer: Buffer; mimeType: string }> {
  const { default: sharp } = await import('sharp');
  const root = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources');
  const portraits = ['albert.webp', 'dash.webp', 'lizi.webp'] as const;
  const portrait = portraits[Math.abs(Math.trunc(index)) % portraits.length];
  const buffer = await sharp(path.join(root, 'albert-companions', portrait)).resize(256, 256).png().toBuffer();
  return { buffer, mimeType: validateBotAvatarBuffer(buffer) };
}
