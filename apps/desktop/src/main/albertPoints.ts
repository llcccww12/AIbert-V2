import type { AlbertPoints } from '../shared/albertPoints.js';
import { getAlbertAccountScope, hasAlbertAuthorization } from './albertLogin.js';
import { getAlbertApiSession } from './albertApiClient.js';

const freshnessMs = 60_000;
let cached: { scope: string; value: AlbertPoints } | undefined;
let inFlight: { scope: string; pending: Promise<AlbertPoints | null> } | undefined;

function amount(value: unknown): number | null {
  if (typeof value !== 'string' || !/^-?\d+(?:\.\d{1,6})?$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export async function readAlbertPoints(force = false): Promise<AlbertPoints | null> {
  const scope = getAlbertAccountScope();
  if (!scope || !hasAlbertAuthorization()) return null;
  if (inFlight?.scope === scope) return inFlight.pending;
  if (!force && cached?.scope === scope && Date.now() - cached.value.fetchedAtMs < freshnessMs) {
    return cached.value;
  }
  const pending = (async () => {
    const api = await getAlbertApiSession();
    const data = await api.json<{
      available: string; quota: string; today_consumption?: string; period_end_at: string;
    }>('/api/v1/billing/account?include_today=1', { redactErrorDetails: true, logLabel: 'enterprise points' });
    if (scope !== getAlbertAccountScope() || !hasAlbertAuthorization()) return null;
    const available = amount(data.available);
    const quota = amount(data.quota);
    if (available === null || quota === null || quota < 0) return null;
    const resetsAtMs = Date.parse(data.period_end_at);
    const value: AlbertPoints = {
      available, quota, today: amount(data.today_consumption),
      resetsAtMs: Number.isFinite(resetsAtMs) ? resetsAtMs : null,
      fetchedAtMs: Date.now(),
    };
    cached = { scope, value };
    return value;
  })();
  const attempt = { scope, pending };
  inFlight = attempt;
  try {
    return await pending;
  } finally {
    if (inFlight === attempt) inFlight = undefined;
  }
}
