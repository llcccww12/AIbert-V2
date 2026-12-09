import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import WebSocket from 'ws';
import { BRAND_NAME } from '@aibert/maker-shared/branding';

import { albertDeviceIdentitySecret } from './authManager';

interface DeviceGrant {
  origin: string;
  accountId: string;
  machineId: string;
  dataOwnerId: string;
  accessToken: string;
  grantId: string;
  expiresAt: number;
}

type BoundDevice = Pick<DeviceGrant, 'origin' | 'machineId' | 'accessToken'>;
const channels = { acp: [1], runtime_api: [1] };
const keyFields = ['origin', 'accountId', 'machineId'] as const;

function deviceKey(grant: DeviceGrant, create = true) {
  const saved = albertDeviceIdentitySecret.read(grant.dataOwnerId);
  if (saved) {
    const record = JSON.parse(saved) as Pick<DeviceGrant, typeof keyFields[number]> & { key: string };
    if (keyFields.some((field) => record[field] !== grant[field])) return null;
    return createPrivateKey({ key: Buffer.from(record.key, 'base64'), type: 'pkcs8', format: 'der' });
  }
  if (!create) return null;
  const { privateKey } = generateKeyPairSync('ed25519');
  const record = {
    origin: grant.origin, accountId: grant.accountId, machineId: grant.machineId,
    key: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  };
  return albertDeviceIdentitySecret.write(JSON.stringify(record), grant.dataOwnerId) ? privateKey : null;
}

/** An explicit Agent-Net recovery proves possession of the existing device key. */
export function signAlbertAgentNetRecovery(grant: DeviceGrant, keys: { signingKey: string; transportKey: string }) {
  const key = deviceKey(grant, false);
  if (!key || key.asymmetricKeyType !== 'ed25519') throw new Error('AGENT_NET_RECOVERY_IDENTITY_REQUIRED');
  const approvedAt = Date.now();
  const payload = JSON.stringify(['aibert-agent-net/device-recovery/1', grant.origin, grant.accountId,
    grant.machineId, grant.grantId, keys.signingKey, keys.transportKey, approvedAt]);
  return { approvedAt, signature: sign(null, Buffer.from(payload), key).toString('base64url') };
}

export function startAlbertDevicePresence(
  authorize: () => Promise<DeviceGrant | null>,
  onReady: (device: BoundDevice | null) => void,
): () => void {
  const bootId = randomUUID();
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let socket: WebSocket | undefined;
  let ready = false;
  let attempts = 0;

  function reconnect(minimum = 0) {
    if (stopped) return;
    const backoff = Math.min(60_000, 1000 * 2 ** Math.min(attempts++, 6));
    retry = setTimeout(() => void connect(), Math.max(minimum, backoff + Math.random() * 500));
    retry.unref();
  }

  function disconnected() {
    if (!ready) return;
    ready = false;
    onReady(null);
  }

  async function connect() {
    try {
      const grant = await authorize();
      if (!grant || stopped) return;
      const key = deviceKey(grant);
      if (!key || key.asymmetricKeyType !== 'ed25519') return;
      const publicKey = createPublicKey(key).export({ format: 'jwk' }).x;
      if (!publicKey) return;
      const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : process.platform;
      const hello = {
        type: 'hello', tunnel_version: 1, channel_kind: 'control', intent: 'bind_identity',
        machine_id: grant.machineId, execution_public_key: publicKey, boot_id: bootId,
        display_name: `${BRAND_NAME} Desktop`, platform, arch: process.arch,
        deployment_mode: 'desktop_managed', lease_epoch: 0, restore_revoked: false, protocols: channels,
      };
      const endpoint = new URL('/api/v1/endpoint-bridge?channel_kind=control&tunnel_version=1&presence=1', grant.origin);
      endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(endpoint, {
        headers: { Authorization: `Bearer ${grant.accessToken}` },
        followRedirects: false, handshakeTimeout: 10_000, maxPayload: 64 << 10, perMessageDeflate: false,
      });
      socket = ws;
      let next = 'challenge';
      let serverId: string | undefined;
      let minimumDelay = 0;
      let renew: ReturnType<typeof setTimeout> | undefined;
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      function expectActivity(ms: number) {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => ws.terminate(), ms);
        watchdog.unref();
      }
      expectActivity(15_000);
      ws.once('open', () => ws.send(JSON.stringify(hello)));
      ws.on('ping', () => expectActivity(70_000));
      ws.on('message', (data, binary) => {
        try {
          if (binary) throw new Error('Unexpected binary presence frame');
          const msg = JSON.parse(data.toString());
          if (msg?.type !== next) throw new Error('Unexpected presence frame');
          if (msg.type === 'challenge' && msg.owner_user_id === grant.accountId &&
              msg.grant_id === grant.grantId && typeof msg.server_id === 'string' &&
              typeof msg.challenge_id === 'string' && typeof msg.nonce === 'string' &&
              typeof msg.server_time === 'string' && Number.isSafeInteger(msg.ttl_ms) &&
              msg.ttl_ms > 0 && Number.isSafeInteger(msg.registration_version)) {
            serverId = msg.server_id;
            // Match AIbert's existing Go endpoint proof, including JSON's HTML escaping.
            const payload = JSON.stringify([
              'monkeyai.endpoint.proof.v1',
              [hello.tunnel_version, hello.channel_kind, hello.intent, hello.machine_id,
                hello.execution_public_key, hello.boot_id, hello.display_name, hello.platform, hello.arch,
                hello.deployment_mode, hello.lease_epoch, hello.restore_revoked, channels.acp, channels.runtime_api],
              [msg.server_id, msg.owner_user_id, msg.challenge_id, msg.nonce, msg.ttl_ms,
                msg.server_time, msg.grant_id, msg.registration_version],
            ]).replace(/[<>&\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
            next = 'ready';
            ws.send(JSON.stringify({ type: 'proof', challenge_id: msg.challenge_id, signature: sign(null, Buffer.from(payload), key).toString('base64url') }));
          } else if (msg.type === 'ready' && msg.bound === true && msg.machine_id === grant.machineId &&
                     msg.server_id === serverId && Number.isSafeInteger(msg.registration_version) &&
                     msg.registration_version > 0 && msg.lease_epoch === undefined && msg.public_addresses === undefined) {
            next = 'presence_ready';
            ws.send(JSON.stringify({ type: 'ready_ack', registration_version: msg.registration_version }));
          } else if (msg.type === 'presence_ready' && !stopped) {
            next = '';
            attempts = 0;
            ready = true;
            expectActivity(70_000);
            renew = setTimeout(() => ws.terminate(), Math.max(0, grant.expiresAt - Date.now() - 20_000));
            renew.unref();
            onReady({ origin: grant.origin, machineId: grant.machineId, accessToken: grant.accessToken });
          } else {
            ws.terminate();
          }
        } catch {
          ws.terminate();
        }
      });
      ws.on('error', () => ws.terminate());
      ws.once('unexpected-response', (_request, response) => {
        const wait = Number(response.headers['retry-after']);
        if (Number.isFinite(wait) && wait > 0) minimumDelay = Math.min(wait * 1000, 300_000);
        response.destroy();
        ws.terminate();
      });
      ws.once('close', () => {
        clearTimeout(watchdog);
        clearTimeout(renew);
        socket = undefined;
        disconnected();
        reconnect(minimumDelay);
      });
    } catch {
      reconnect();
    }
  }

  void connect();
  return () => {
    stopped = true;
    clearTimeout(retry);
    disconnected();
    socket?.terminate();
  };
}
