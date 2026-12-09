import { ownerScopedUserDataPath } from '../appSessionState.js';
import { AIbertMakeHistoryStore } from './historyStore.js';

/** Capture before awaiting; never resolve an old operation against a newly signed-in owner. */
export function captureMakeHistoryStore(): AIbertMakeHistoryStore {
  return new AIbertMakeHistoryStore(ownerScopedUserDataPath('personal-build-history'));
}
