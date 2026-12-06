import { getAlbertAccountScope, getAlbertAuthorization } from './albertLogin.js';
import { getAlbertWorkspace, type AlbertWorkspace } from './albertWorkspace.js';
import { publishAlbertPersonalSubscriptionPolicy, readAlbertPersonalSubscriptionPolicy } from './albertSubscriptionPolicyState.js';
export { allowsAlbertPersonalSubscriptions } from './albertSubscriptionPolicyState.js';

const POLICY_TTL_MS = 30_000;
const FAILED_READ_TTL_MS = 5_000;

let pending: { workspace: AlbertWorkspace; result: Promise<boolean> } | undefined;

/** Read the current user's policy using the existing enterprise OAuth refresh path. */
export async function refreshAlbertPersonalSubscriptionPolicy(): Promise<boolean> {
  const workspace = getAlbertWorkspace();
  if (!workspace) return false;
  const cached = readAlbertPersonalSubscriptionPolicy(workspace);
  if (cached !== undefined) return cached;
  if (pending?.workspace === workspace) return pending.result;

  const result = readPolicy(workspace);
  const attempt = { workspace, result };
  pending = attempt;
  try {
    return await result;
  } finally {
    if (pending === attempt) pending = undefined;
  }
}

async function readPolicy(workspace: AlbertWorkspace): Promise<boolean> {
  let allowed = false;
  let ttl = FAILED_READ_TTL_MS;
  try {
    const scope = getAlbertAccountScope();
    const access = scope ? await getAlbertAuthorization() : null;
    if (access?.origin === workspace.origin && getAlbertWorkspace() === workspace &&
        getAlbertAccountScope() === scope) {
      const response = await fetch(workspace.origin + '/api/v1/me', {
        headers: { Authorization: `Bearer ${access.accessToken}` },
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) {
        const account = await response.json() as { id?: unknown; allow_personal_subscriptions?: unknown } | null;
        if (getAlbertAccountScope() === scope && account?.id === workspace.accountId) {
          allowed = account.allow_personal_subscriptions === true;
          ttl = POLICY_TTL_MS;
        }
      }
    }
  } catch {
    // An unavailable policy endpoint cannot authorize use of a personal source.
  }
  if (getAlbertWorkspace() !== workspace) return false;
  publishAlbertPersonalSubscriptionPolicy({ workspace, allowed, expiresAt: Date.now() + ttl });
  return allowed;
}
