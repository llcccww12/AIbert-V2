import { AIBERT_MAKE_ENABLED, isAIbertMakeSource } from '@aibert/maker-shared/aibert-make-feature';
import { throwIpcError } from '../utils/ipcValidate.js';

export function assertAIbertMakeEnabled(): void {
  if (!AIBERT_MAKE_ENABLED) {
    throwIpcError('UNSUPPORTED_CAPABILITY', 'AIbert Make is currently unavailable');
  }
}

/** Check persisted purpose, including historical upstream-merge tasks. */
export function assertCindyMakeSessionAvailable(source: string | null | undefined): void {
  if (isAIbertMakeSource(source)) assertAIbertMakeEnabled();
}
