import { isIPv4 } from 'node:net';
import { KEY_PATTERN, type DeviceCertificate } from '@aibert/agent-net-protocol';
import { verifyCertificate } from './identity.js';
import { AgentNetError, startAgentNetRelay, type RelayOptions } from './server.js';

export const ACCOUNT_MEMBER_PATH = '/api/agent-net/account-member';
export const ACCOUNT_RELAY_RENEW_MS = 60_000;
const LEASE_MS = 3 * ACCOUNT_RELAY_RENEW_MS;
const ACCOUNT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function accountRelayOrigin(input: unknown, allowLan = false): string | null {
  if (typeof input !== 'string' || input.length > 2048) return null;
  try {
    const url = new URL(input.trim());
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    if (url.protocol === 'https:') return url.origin;
    if (url.protocol !== 'http:') return null;
    if (['127.0.0.1', 'localhost', '[::1]', 'aibert.localhost'].includes(url.hostname)) return url.origin;
    const octets = url.hostname.split('.');
    if (allowLan && isIPv4(url.hostname) && (
      octets[0] === '10' || octets[0] === '192' && octets[1] === '168'
      || octets[0] === '172' && Number(octets[1]) >= 16 && Number(octets[1]) <= 31
    )) return url.origin;
  } catch { /* Invalid addresses have no route. */ }
  return null;
}

type AccountRelayOptions = Pick<RelayOptions, 'dataDir' | 'host' | 'port' | 'tls' | 'logger' | 'now'> & {
  authority: string;
  accountId: string;
  rootPublicKey: string;
  name: string;
  fetch?: typeof fetch;
};

/** The account authority signs device keys and checks current membership. This relay only carries data. */
export function startAccountRelay(options: AccountRelayOptions) {
  const { authority, accountId, rootPublicKey } = options;
  const origin = accountRelayOrigin(authority);
  const name = options.name.trim().slice(0, 64);
  if (!origin || !ACCOUNT_ID.test(accountId) || !KEY_PATTERN.test(rootPublicKey) || !name) {
    throw new AgentNetError(400, 'INVALID_ACCOUNT_RELAY_CONFIG');
  }
  const now = options.now ?? Date.now;
  const leases = new Map<string, { signature: string; until: number }>();
  const networkId = 'account:' + accountId;
  return startAgentNetRelay({
    dataDir: options.dataDir, host: options.host, port: options.port, tls: options.tls, logger: options.logger, now,
    mode: 'official',
    accountRelay: { authority: origin, name, active(certificate) {
      const lease = leases.get(certificate.deviceId);
      return lease?.signature === certificate.signature && lease.until > now();
    }, admit(certificate) {
      for (const [id, lease] of leases) if (lease.until <= now()) leases.delete(id);
      leases.set(certificate.deviceId, { signature: certificate.signature, until: Math.min(now() + LEASE_MS, certificate.expiresAt) });
    } },
    async enroll(_req, body) {
      const proof = body.accountProof;
      if (typeof proof !== 'string' || !proof.startsWith('AgentNet ') || proof.length > 12_000
        || typeof body.deviceName !== 'string' || !body.deviceName.trim() || body.deviceName.length > 64) {
        throw new AgentNetError(400, 'ACCOUNT_RELAY_PROOF_REQUIRED');
      }
      let response: Response;
      try {
        response = await (options.fetch ?? fetch)(origin + ACCOUNT_MEMBER_PATH, {
          headers: { Authorization: proof }, redirect: 'error', signal: AbortSignal.timeout(5_000),
        });
      } catch { throw new AgentNetError(503, 'ACCOUNT_RELAY_AUTHORITY_UNAVAILABLE'); }
      if (!response.ok) {
        if ([401, 403].includes(response.status)) {
          // The proof is untrusted until verified by the authority. A denial never edits another device's lease.
          throw new AgentNetError(403, 'ACCOUNT_RELAY_MEMBERSHIP_DENIED');
        }
        throw new AgentNetError(503, 'ACCOUNT_RELAY_AUTHORITY_UNAVAILABLE');
      }
      let certificate: DeviceCertificate;
      try { ({ certificate } = await response.json()); }
      catch { throw new AgentNetError(503, 'ACCOUNT_RELAY_AUTHORITY_UNAVAILABLE'); }
      if (!verifyCertificate(rootPublicKey, certificate, now())
        || certificate.networkId !== networkId || certificate.subject !== accountId) {
        throw new AgentNetError(403, 'ACCOUNT_RELAY_MEMBERSHIP_DENIED');
      }
      return { networkId, rootPublicKey, certificate, name, deviceName: body.deviceName };
    },
  });
}
