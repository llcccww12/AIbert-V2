import { throwIpcError } from '../utils/ipcValidate.js';
import { assertCindyMakeSessionAvailable } from '../personal-build/featureGate.js';
import {
  AIBERT_MAKE_SESSION_SOURCE,
  AIBERT_MAKE_VENDOR_OPTION_KEY,
} from '../../shared/aibertMakeSession.js';

export interface AIbertMakeStartOptions {
  id?: string;
  remoteHostId?: string | null;
  vendorOptions?: Record<string, unknown>;
}

/**
 * The Cindy Make purpose is persisted by `sessions.source`, never trusted from
 * whichever renderer reconstructs CreateOpts. Every local create/resume funnel
 * passes bootstrapSession, so hydrating the marker there makes the three
 * harness gates (Claude registration, Pi server list, Codex thread config) and
 * the tool's own call-time check all read the same fact.
 */
export async function applyPersistedCindyMakeMarker(
  o: AIbertMakeStartOptions,
  readSource: (sessionId: string) => Promise<string | null>,
): Promise<boolean> {
  if (typeof o.id !== 'string' || !o.id) return false;
  const source = await readSource(o.id);
  assertCindyMakeSessionAvailable(source);
  if (source !== AIBERT_MAKE_SESSION_SOURCE) return false;
  if (o.remoteHostId) {
    throwIpcError('UNSUPPORTED_CAPABILITY', 'AIbert Make tasks are local-only');
  }
  o.vendorOptions = { ...(o.vendorOptions ?? {}), [AIBERT_MAKE_VENDOR_OPTION_KEY]: true };
  return true;
}
