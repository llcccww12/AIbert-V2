import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startAgentNetRelay, issueCertificate, publicBytes, verifySignature, enrollmentPayload, KEY_PATTERN } from '../../packages/agent-net-relay/src/index.ts';
import { createAgentNetSharingAuth } from '../../packages/agent-net-relay/src/sharingAuth.ts';
import { AppError } from '../../packages/device-link-sharing/src/errors.ts';

const [dataDir, backend, publicUrl, port] = process.argv.slice(2);
const key = process.env.AIBERTAI_SHARED_RELAY_KEY;
if (!dataDir || !key || key.length < 32 || !/^http:\/\/127\.0\.0\.1:\d+$/.test(backend ?? '')) throw new Error('Private sharing relay configuration is missing');
mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const signer = join(dataDir, 'certificate-key.pem');
try {
  writeFileSync(signer, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
const root = createPrivateKey(readFileSync(signer));
const sharing = createAgentNetSharingAuth({ issuer: publicUrl, region: 'global', accountAlgorithm: 'EdDSA',
  jwksUrl: backend + '/.well-known/aibert-sharing-jwks.json' });
async function request(path, headers, body) {
  const response = await fetch(backend + path, { method: 'POST', redirect: 'error',
    headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new AppError(response.status >= 500 ? 'SERVICE_UNAVAILABLE' : 'ACCOUNT_AUTH_INVALID',
    response.status >= 500 ? 503 : 403, 'AIbert could not verify the sharing account');
  return response.json();
}
const relay = await startAgentNetRelay({
  mode: 'official', dataDir, host: '127.0.0.1', port: Number(port), publicUrl,
  sharing: { ...sharing, async sharedTaskAccess(task, guest) {
    const { allowed } = await request('/api/internal/v1/shared-task-membership', { 'X-AIbert-Relay-Key': key },
      { session: task.sessionId, owner: task.ownerAccountId, host: task.hostDeviceId, guest });
    return allowed === true;
  } },
  async enroll(req, body) {
    const { deviceId, signingKey, transportKey, name, signature } = body;
    if (typeof req.headers.authorization !== 'string' || !req.headers.authorization.startsWith('Bearer ')
      || typeof deviceId !== 'string' || typeof name !== 'string' || name.length < 1 || name.length > 64
      || typeof signingKey !== 'string' || !KEY_PATTERN.test(signingKey) || typeof transportKey !== 'string' || !KEY_PATTERN.test(transportKey)
      || typeof signature !== 'string' || !verifySignature(signingKey, enrollmentPayload({ deviceId, signingKey, transportKey, name }), signature)) {
      throw new AppError('ENROLLMENT_PROOF_INVALID', 400, 'Invalid device enrollment proof');
    }
    const recovery = body.rejoin === true && body.recovery && typeof body.recovery === 'object'
      ? { approvedAt: body.recovery.approvedAt, signature: body.recovery.signature, signingKey, transportKey }
      : undefined;
    const bound = await request('/api/v1/shared-task-identity', { Authorization: req.headers.authorization },
      recovery ? { recovery } : {});
    if (bound.deviceId !== deviceId || typeof bound.accountId !== 'string') throw new AppError('ACCOUNT_AUTH_INVALID', 403, 'Device does not match this account');
    const networkId = 'account:' + bound.accountId;
    const issue = serial => issueCertificate(root, { networkId, subject: bound.accountId,
      identity: { deviceId, signingKey, transportKey }, role: 'owner', lifetimeMs: 2 * 24 * 60 * 60_000, serial });
    return { networkId, name: 'AIbert', deviceName: name, rootPublicKey: publicBytes(root), certificate: issue(),
      issueWithSerial: issue, recoveryApprovedAt: bound.recoveryApprovedAt };
  },
});
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => void relay.close().then(() => process.exit(0)));
