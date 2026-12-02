import * as blobs from '../local-media/blobStore.desktop.js';
import * as ingest from '../local-media/ingest.js';
import * as journal from '../local-media/refCompensationJournal.desktop.js';
/** Platform assembly for the shared service. */
import { app } from 'electron';
import { createAttachmentRecoveryService } from './oversizedAttachmentRecoveryCore.js';
export const { createAttachmentRecovery, createRequestSizeController, attachmentPreservation, attachmentStorageRoots } = createAttachmentRecoveryService({ getUserDataDir: () => app.getPath('userData'), media: { ...blobs, ...ingest, ...journal } });
