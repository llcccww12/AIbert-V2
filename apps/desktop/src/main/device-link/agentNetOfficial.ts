import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createHash, createPrivateKey, randomBytes } from 'node:crypto';
import { openLinkWebSocket } from './linkWebSocket.desktop.js';
import { certificatePayload, certificatePolicyValid } from '@aibert/agent-net-protocol';
import { identityFromSeed, publicBytes, verifyCertificate, verifySignature, type Identity } from '@aibert/agent-net-relay';
import { AgentNetClient, acceptEnrollment, createEnrollmentRequest } from '@aibert/agent-net-relay/client';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState.js';
import { getClientEndpoint } from '../clientEndpointsService.js';
import { getActiveAuthRealm, getCurrentUserId, getDeviceId, getRetiredDeviceIds } from './sharingIdentity.js';
import { ALBERT_DESKTOP_BRAND, BRAND_NAME } from '@aibert/maker-shared/branding';
import { getAlbertApiSession } from '../albertApiClient.js';
import { privateSharingIdentity } from './sharingIdentity.js';
import { serverApiFetch } from '../serverApiClient.desktop.js';
import { outboundFetch } from '../maker-host/outbound-fetch.desktop.js';
import { readRelaySecrets, writeRelaySecrets, relayDataPath, type RelaySecrets } from './selfHostedRelayConfig.js';
import { activeSelfHostedRelay } from './selfHostedRelayRouting.js';
import { withCrossProcessLock } from './crossProcessLock.js';
import { isTemporaryProviderMetadataFailure } from './providerMetadataContinuity.js';

const renewalMargin = 24 * 60 * 60_000;
const inflight = new Map<string, Promise<AgentNetClient>>();
export function officialAgentNetBase(): string { return (ALBERT_DESKTOP_BRAND ? privateSharingIdentity()?.origin ?? '' : getClientEndpoint('agentNetApiBaseUrl')).replace(/\/+$/, ''); }
/** A stable namespace inside the existing account-scoped encrypted credential store. */
export function officialAgentNetSlot(base = officialAgentNetBase()): string {
  return officialVaultSlot(base, 'aibert-agent-net/official-vault/2');
}
function officialVaultSlot(base: string, namespace: string): string {
  const bytes = createHash('sha256').update(JSON.stringify([namespace, getActiveAuthRealm(), base, ...(ALBERT_DESKTOP_BRAND ? [getCurrentUserId(), getDeviceId()] : [])])).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 0x40; bytes[8] = (bytes[8] & 63) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
/**
 * Ignore enrollments issued to identities this computer gave up in an explicit conflict repair.
 * An unrelated mismatched certificate still fails identity validation below.
 */
function currentEnrollment(secrets: RelaySecrets): RelaySecrets['agentNet'] {
  const stored = secrets.agentNet;
  return stored && getRetiredDeviceIds().includes(stored.certificate.deviceId) ? undefined : stored;
}
function enrolledKeys(stored: NonNullable<RelaySecrets['agentNet']>): Identity {
  const signingPrivateKey = createPrivateKey(stored.signingPrivateKey), transportPrivateKey = createPrivateKey(stored.transportPrivateKey);
  const c = stored.certificate;
  if (stored.version !== 2 || signingPrivateKey.asymmetricKeyType !== 'ed25519' || transportPrivateKey.asymmetricKeyType !== 'x25519'
    || !c.networkId.startsWith('account:') || c.subject !== getCurrentUserId() || c.deviceId !== getDeviceId()
    || c.signingKey !== publicBytes(signingPrivateKey) || c.transportKey !== publicBytes(transportPrivateKey)) throw new Error('AGENT_NET_IDENTITY_MISMATCH');
  return { deviceId: c.deviceId, signingPrivateKey, transportPrivateKey, signingKey: c.signingKey, transportKey: c.transportKey };
}

/** The pre-brand certificate proves which keys were enrolled. It is never used on the wire. */
function preBrandEnrollment(base: string): { keys: Identity; rootPublicKey: string } | null {
  if (!ALBERT_DESKTOP_BRAND) return null;
  const slot = officialVaultSlot(base, 'cindy-agent-net/official-vault/2');
  const secrets = readRelaySecrets(slot, { fresh: true });
  if (!secrets && existsSync(relayDataPath('secrets', slot + '.enc'))) throw new Error('AGENT_NET_IDENTITY_UNREADABLE');
  const stored = secrets && currentEnrollment(secrets);
  if (!stored) return null;
  const c = stored.certificate;
  if (!certificatePolicyValid(c, c.issuedAt) || !verifySignature(stored.rootPublicKey,
    certificatePayload(c).replace('aibert-agent-net/certificate/2', 'cindy-agent-net/certificate/2'), c.signature)) {
    throw new Error('AGENT_NET_IDENTITY_MISMATCH');
  }
  return { keys: enrolledKeys(stored), rootPublicKey: stored.rootPublicKey };
}

function identity(slot: string, secrets: RelaySecrets): Identity {
  const stored = currentEnrollment(secrets);
  if (!stored) {
    const deviceId = getDeviceId();
    // A cloned profile may share the old seed. Keep the other device's keys distinct from the new identity.
    const context = getRetiredDeviceIds().length > 0 ? `${slot}/replacement/${deviceId}` : slot;
    return identityFromSeed(context, secrets.seed, deviceId);
  }
  const c = stored.certificate;
  if (!verifyCertificate(stored.rootPublicKey, c, c.issuedAt)) throw new Error('AGENT_NET_IDENTITY_MISMATCH');
  return enrolledKeys(stored);
}
function client(base: string, secrets: RelaySecrets): AgentNetClient | null {
  const keys = identity(officialAgentNetSlot(base), secrets), stored = currentEnrollment(secrets);
  if (!stored || stored.certificate.expiresAt <= Date.now()) return null;
  return new AgentNetClient(base, keys, stored.certificate, stored.rootPublicKey, undefined, {
    fetch: outboundFetch, createWebSocket: (url, options) => openLinkWebSocket('agent-net', url, options),
  });
}
/**
 * This account's enrolled official identity, also after its certificate expired, or null. Only for the signed statement that this
 * device's Agent-Net is off (agentNetRuntime.ts `agentNetTransportAttestation`): the certificate is renewed only while Agent-Net is on,
 * and peers accept "off" from an expired, unrevoked certificate (agentNetTransportStatement.ts). Never enrolls; a device that never
 * joined has none (and no peer asks it for a statement).
 */
export function officialAgentNetStatementIdentity(): Identity | null {
  if (isAppSessionBoundaryPending() || activeSelfHostedRelay() || !getCurrentUserId()) return null;
  const base = officialAgentNetBase(); if (!base) return null;
  const slot = officialAgentNetSlot(base), secrets = readRelaySecrets(slot);
  return secrets && currentEnrollment(secrets) ? identity(slot, secrets) : null;
}
export function currentOfficialAgentNetClient(): AgentNetClient | null {
  return isAppSessionBoundaryPending() || activeSelfHostedRelay() ? null : outgoingOfficialAgentNetClient();
}
/** Account-handover close only: the boundary is pending but the outgoing owner
 * has not been replaced yet. The caller must verify the outgoing scope is still
 * current, match the result against the persisted route, and capture it
 * synchronously before the owner commit. Not gated on the selected relay: a
 * task hosted on the official service stays there after a relay switch. */
export function outgoingOfficialAgentNetClient(): AgentNetClient | null {
  if (!getCurrentUserId()) return null;
  const base = officialAgentNetBase(); if (!base) return null;
  const stored = readRelaySecrets(officialAgentNetSlot(base)); return stored ? client(base, stored) : null;
}
/**
 * Enrollment uses the existing token-refreshing account client. Member traffic never carries its token.
 * `rejoin`: the user asked to bring this device back after it was removed from the account (「重新加入」). Its stored
 * certificate was revoked with the removal even if it has not expired, so this enrolls again whatever its expiry, and asks the
 * service to lift the removal (`rejoin: true`; without it the service keeps refusing a removed device).
 */
export function ensureOfficialAgentNetClient(name: string, options: { rejoin?: boolean } = {}): Promise<AgentNetClient> {
  const rejoin = options.rejoin === true;
  const base = officialAgentNetBase(), scope = activeOwnerScopeKey(), subject = getCurrentUserId(), slot = officialAgentNetSlot(base);
  const deviceId = getDeviceId();
  const assertCurrent = () => {
    if (!base || !subject || activeOwnerScopeKey() !== scope || getCurrentUserId() !== subject || isAppSessionBoundaryPending()
      || getDeviceId() !== deviceId || activeSelfHostedRelay() || officialAgentNetBase() !== base) throw new Error('AGENT_NET_OWNER_CHANGED');
  };
  assertCurrent();
  const url = new URL(base);
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:'
    && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]', 'aibert.localhost'].includes(url.hostname)))) throw new Error('SECURE_AGENT_NET_URL_REQUIRED');
  const routineKey = scope + '\0' + base;
  const rejoinKey = routineKey + '\0rejoin';
  const key = rejoin ? rejoinKey : routineKey;
  const existing = inflight.get(rejoinKey) ?? (!rejoin ? inflight.get(routineKey) : undefined);
  if (existing) return existing;
  // Finish any earlier write before restoring the membership. New callers use the restored identity.
  const pendingRenewal = rejoin ? inflight.get(routineKey) : undefined;
  const locked = async <T>(operation: () => Promise<T> | T): Promise<T> => {
    const lock = relayDataPath('secrets', slot + '.initialize.lock');
    await fs.mkdir(path.dirname(lock), { recursive: true, mode: 0o700 }); assertCurrent();
    return withCrossProcessLock(lock, { label: 'agent-net-identity', waitMs: 3000 }, async (status) => {
      assertCurrent(); if (!status.held) throw new Error('AGENT_NET_IDENTITY_BUSY'); return operation();
    });
  };
  const work = (async () => {
    if (pendingRenewal) await pendingRenewal.catch(() => undefined);
    const { secrets, recovered } = await locked(() => {
      let value = readRelaySecrets(slot, { fresh: true });
      if (!value && existsSync(relayDataPath('secrets', slot + '.enc'))) throw new Error('AGENT_NET_IDENTITY_UNREADABLE');
      const recovered = value && currentEnrollment(value) ? null : preBrandEnrollment(base);
      if (!value) { value = { credential: 'agent-net-only', seed: randomBytes(32).toString('base64url') }; writeRelaySecrets(slot, value); }
      return { secrets: value, recovered };
    });
    const ready = rejoin ? null : client(base, secrets);
    if (ready && ready.certificate.expiresAt - Date.now() > renewalMargin) return ready;
    const keys = recovered?.keys ?? identity(slot, secrets);
    const request = createEnrollmentRequest(keys, name.trim().slice(0, 64) || BRAND_NAME);
    const body = rejoin ? { ...request, rejoin: true } : { ...request, reportRevocation: true };
    let response: unknown;
    try { response = ALBERT_DESKTOP_BRAND
      ? await (await getAlbertApiSession()).json('/api/agent-net/enroll', {
        method: 'POST', body, timeoutMs: 10_000, redactErrorDetails: true, beforeHop: assertCurrent,
        allowedRedactedErrorCodes: ['DEVICE_REVOKED', 'DEVICE_REENROLLMENT_REQUIRES_APPROVAL'],
      })
      : await serverApiFetch('/api/agent-net/enroll', {
      baseUrl: () => { assertCurrent(); return base; }, method: 'POST', body,
      timeoutMs: 10_000, cache: 'no-store', logLabel: '/api/agent-net/enroll', redactErrorDetails: true,
      allowedRedactedErrorCodes: ['DEVICE_REVOKED', 'DEVICE_REENROLLMENT_REQUIRES_APPROVAL', 'ACCOUNT_AUTH_INVALID', 'ENROLLMENT_PROOF_INVALID'],
    }); } catch (error) {
      assertCurrent();
      // Early renewal is optional while the original identity is still valid.
      // The socket's existing renewal timer retries without extending expiry.
      if (ready && ready.certificate.expiresAt > Date.now() && isTemporaryProviderMetadataFailure(error)) return ready;
      throw error;
    }
    assertCurrent();
    const enrolled = acceptEnrollment(keys, response, subject!, recovered?.rootPublicKey ?? secrets.agentNet?.rootPublicKey);
    return locked(() => {
      const latest = readRelaySecrets(slot, { fresh: true });
      if (!latest || latest.seed !== secrets.seed) throw new Error('AGENT_NET_IDENTITY_CHANGED');
      const registered = recovered && currentEnrollment(latest);
      if (registered && (registered.certificate.signingKey !== keys.signingKey
        || registered.certificate.transportKey !== keys.transportKey || registered.rootPublicKey !== enrolled.rootPublicKey)) {
        throw new Error('AGENT_NET_IDENTITY_CHANGED');
      }
      const next = { ...latest, agentNet: { version: 2 as const, ...enrolled,
        signingPrivateKey: String(keys.signingPrivateKey.export({ type: 'pkcs8', format: 'pem' })),
        transportPrivateKey: String(keys.transportPrivateKey.export({ type: 'pkcs8', format: 'pem' })),
      } };
      writeRelaySecrets(slot, next); return client(base, next)!;
    });
  })();
  inflight.set(key, work);
  void work.finally(() => { if (inflight.get(key) === work) inflight.delete(key); }).catch(() => undefined);
  return work;
}
