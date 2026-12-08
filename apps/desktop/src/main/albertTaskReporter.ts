import { createHash } from 'node:crypto';
import { app } from 'electron';
import { eq } from 'drizzle-orm';
import { ALBERT_DESKTOP_BRAND } from '@aibert/maker-shared/branding';
import type { PiNativeProvidersResult, Session } from '@aibert/maker-core';
import { ALBERT_SERVER_MODEL_PROVIDER_ID } from '../shared/albertServerUrl.js';
import { activeOwnerScopeKey, getActiveAppSession, isAppSessionBoundaryPending, onAppSessionInvalidated } from './appSessionState.js';
import { tryGetDbClient } from './localDb/client/current.js';
import { sessions } from './localDb/schema.js';
import type { PreparedSessionEvent } from './maker-ipc/sessionEventPreparation.js';
import { getSessionProvider } from './maker-host/session-provider-store.js';
import { userDataPath } from './userDataPath.js';
import { atomicWriteFileSync, readAtomicFileSync } from './utils/atomicWriteFile.js';

export interface AlbertTaskReportingGrant {
  origin: string;
  machineId: string;
  accessToken: string;
}

const outcomes = ['complete', 'interrupted', 'error', 'max_turns', 'output_limit', 'unknown'] as const;
type Outcome = typeof outcomes[number];
type TaskEvent = { sessionId: string; key: string } & (
  { kind: 'start'; modelId?: string; inputText?: string } | { kind: 'idle' } |
  { kind: 'end'; outcome: Outcome; usage?: unknown }
);
type ReportedInput = { kind: 'message'; text?: string; text_truncated?: true };
type ReportedUsage = {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
};
interface Job {
  sessionId: string;
  key: string;
  startedAt: number;
  version: string;
  modelId?: string;
  sessionStartedAt?: number;
  index?: number;
  end?: { at: number; outcome: Outcome; usage?: ReportedUsage };
}
type Device = Pick<AlbertTaskReportingGrant, 'origin' | 'machineId'>;
interface ReporterDeps {
  ownerScope(): string | null;
  version(): string;
  readStart(sessionId: string): Promise<number | undefined>;
  fetch: typeof globalThis.fetch;
  store: { read(): unknown; write(snapshot: Device & { jobs: Job[] }): void };
}

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const localTaskId = /^[a-zA-Z0-9_-]{1,128}$/;
const maxJobs = 128;
const maxFailures = 6;
const emptySnapshot = `sha256:${createHash('sha256').update('[]').digest('hex')}`;

function validTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value < 8.64e15;
}

export function backendTaskId(localId: string, deviceId: string): string {
  if (uuid.test(localId)) return localId;
  const digest = createHash('sha256').update(`aibert-task\0${deviceId}\0${localId}`).digest();
  digest[6] = (digest[6]! & 0x0f) | 0x80;
  digest[8] = (digest[8]! & 0x3f) | 0x80;
  const hex = digest.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function attributeAlbertPiSession(
  result: PiNativeProvidersResult, sessionId: string, device: Device,
): PiNativeProvidersResult {
  if (!localTaskId.test(sessionId)) return result;
  const taskId = backendTaskId(sessionId, device.machineId);
  return { ...result, providers: result.providers.map(provider => {
    if ((provider.sourceProviderId ?? provider.id) !== ALBERT_SERVER_MODEL_PROVIDER_ID) return provider;
    return { ...provider, models: provider.models.map(model => {
      const endpoint = (model.baseUrl ?? provider.baseUrl).replace(/\/$/, '');
      if (endpoint !== device.origin && endpoint !== device.origin + '/v1') return model;
      return { ...model, headers: { ...model.headers,
        'X-MAI-Session-ID': taskId, 'X-MAI-Session-Attribution': 'optional' } };
    }) };
  }) };
}

function validTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function validReportedUsage(usage: ReportedUsage | undefined): usage is ReportedUsage {
  return Boolean(usage && [usage.input_tokens, usage.output_tokens, usage.cache_read_input_tokens,
    usage.cache_creation_input_tokens].every(validTokenCount));
}

function makeReportedUsage(value: unknown): ReportedUsage | undefined {
  if (!value || typeof value !== 'object') return;
  const { inputTokens, outputTokens, cacheReadTokens = 0, cacheCreationTokens = 0 } = value as Record<string, unknown>;
  if (!validTokenCount(inputTokens) || !validTokenCount(outputTokens) ||
      !validTokenCount(cacheReadTokens) || !validTokenCount(cacheCreationTokens)) return;
  // Pi tracks cached input separately. The history total includes it, like the model gateway.
  const input = inputTokens + cacheReadTokens + cacheCreationTokens;
  if (!Number.isSafeInteger(input) || input + outputTokens === 0) return;
  return { input_tokens: input, output_tokens: outputTokens, cache_read_input_tokens: cacheReadTokens,
    cache_creation_input_tokens: cacheCreationTokens };
}

function recoverJobs(snapshot: unknown, device: Device): Job[] {
  if (!snapshot || typeof snapshot !== 'object') return [];
  const { origin, machineId, jobs } = snapshot as Partial<Device & { jobs: Job[] }>;
  if (origin !== device.origin || machineId !== device.machineId || !Array.isArray(jobs)) return [];
  return jobs.slice(0, maxJobs).flatMap((job) => {
    if (!job || typeof job.sessionId !== 'string' || !localTaskId.test(job.sessionId) ||
        typeof job.key !== 'string' || job.key.length > 160 || !validTime(job.startedAt) ||
        typeof job.version !== 'string' || job.version.length > 128 ||
        (job.sessionStartedAt !== undefined && !validTime(job.sessionStartedAt)) ||
        (job.index !== undefined && (!Number.isInteger(job.index) || job.index < 1)) ||
        (job.end && (!validTime(job.end.at) || job.end.at < job.startedAt || !outcomes.includes(job.end.outcome)))) return [];
    // The prior process cannot supply a reliable crash time. Do not bill the
    // interval spent offline as active task time.
    const { sessionId, key, startedAt, version, modelId, sessionStartedAt, index, end } = job;
    return [{ sessionId, key, startedAt, version, modelId: validModelId(modelId), sessionStartedAt, index,
      end: end ? { at: end.at, outcome: end.outcome,
        ...(validReportedUsage(end.usage) ? { usage: end.usage } : {}) } : { at: startedAt, outcome: 'interrupted' as const } }];
  });
}

function validModelId(value: unknown): string | undefined {
  return typeof value === 'string' && uuid.test(value) ? value : undefined;
}

function makeReportedInput(text: string): ReportedInput {
  const clean = text.replaceAll('\0', '');
  const bytes = Buffer.from(clean, 'utf8');
  const limit = 8192;
  if (bytes.length <= limit) return { kind: 'message', text: clean };
  let end = limit;
  while ((bytes[end]! & 0xc0) === 0x80) end--;
  return { kind: 'message', text: bytes.toString('utf8', 0, end), text_truncated: true };
}

class ReportError extends Error {
  constructor(readonly status: number, readonly delay: number, readonly cursor?: number) {
    super('AIbert task report rejected');
  }
}

export function createAlbertTaskReporter(deps: ReporterDeps) {
  let scope: string | null = null;
  let grant: AlbertTaskReportingGrant | null = null;
  let device: Device | null = null;
  let jobs: Job[] = [];
  let request: AbortController | null = null;
  let wake: NodeJS.Timeout | undefined;
  let failures = 0;
  let dirty = false;
  let saveQueued = false;
  const idle = new Map<Job, NodeJS.Timeout>();
  const latestStarted = new Map<string, { key: string; at: number }>();
  // Content and its consent stay in memory. The offline journal holds metadata only.
  const inputs = new WeakMap<Job, ReportedInput>();
  const textAllowed = new WeakSet<Job>();

  function save(): void {
    if (!dirty || !device) return;
    try {
      deps.store.write({ ...device, jobs });
      dirty = false;
    } catch { /* Unavailable journaling must not interrupt a local task. */ }
  }

  function changed(): void {
    dirty = true;
    if (saveQueued) return;
    saveQueued = true;
    queueMicrotask(() => { saveQueued = false; save(); pump(); });
  }

  function reset(): void {
    save();
    request?.abort();
    clearTimeout(wake);
    for (const timer of idle.values()) clearTimeout(timer);
    idle.clear();
    latestStarted.clear();
    scope = grant = device = request = null;
    jobs = [];
    wake = undefined;
    failures = 0;
    dirty = false;
  }

  function readScope(): string | null {
    const current = deps.ownerScope();
    if (current !== scope) {
      reset();
      scope = current;
    }
    return current;
  }

  async function send(
    target: AlbertTaskReportingGrant, signal: AbortSignal, method: 'PUT' | 'POST', path: string, body: object,
  ): Promise<{ ack: number; recordInputText: boolean }> {
    const response = await deps.fetch(`${target.origin}/api/v1/sessions/${path}`, {
      method, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      headers: { Authorization: `Bearer ${target.accessToken}`, 'X-MAI-Machine-ID': target.machineId, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => null) as {
      acked_turn?: number;
      record_input_text?: boolean;
      error?: { code?: string; references?: { acked_turn?: number } };
    } | null;
    if (!response.ok) {
      const retrySeconds = Number(response.headers.get('Retry-After'));
      throw new ReportError(response.status,
        Number.isFinite(retrySeconds) ? Math.min(120_000, Math.max(0, retrySeconds * 1000)) : 0,
        payload?.error?.code === 'cursor_mismatch' ? payload.error.references?.acked_turn : undefined);
    }
    const ack = payload?.acked_turn;
    if (typeof ack !== 'number' || !Number.isInteger(ack) || ack < 0) throw new Error('Missing task-report acknowledgment');
    return { ack, recordInputText: payload?.record_input_text === true };
  }

  async function upload(job: Job, target: AlbertTaskReportingGrant, signal: AbortSignal): Promise<void> {
    const taskId = backendTaskId(job.sessionId, target.machineId);
    if (job.index === undefined) {
      if (job.sessionStartedAt === undefined) {
        const createdAt = await deps.readStart(job.sessionId);
        signal.throwIfAborted();
        job.sessionStartedAt = validTime(createdAt) ? Math.min(createdAt, job.startedAt) : job.startedAt;
        changed();
        save();
      }
      const { ack, recordInputText } = await send(target, signal, 'PUT', taskId, {
        activity: 'running', state_seq: job.startedAt, session_type: 'conversation',
        model_id: job.modelId,
        started_at: new Date(job.sessionStartedAt).toISOString(),
        client: { type: 'desktop', machine_id: target.machineId, version: job.version },
      });
      signal.throwIfAborted();
      job.index = ack + 1;
      if (recordInputText) textAllowed.add(job);
      else inputs.delete(job);
      changed();
      return;
    }

    const end = job.end!;
    const body = {
      facts_version: 1, snapshots: [{ snapshot_id: emptySnapshot, items: [] }],
      turns: [{ turn_index: job.index, input_seq: job.index,
        model_id: job.modelId,
        started_at: new Date(job.startedAt).toISOString(), ended_at: new Date(end.at).toISOString(),
        stop_reason: end.outcome, resources_snapshot_id: emptySnapshot,
        ...(end.usage ? { usage: end.usage } : {}),
        input: (textAllowed.has(job) ? inputs.get(job) : undefined) ?? { kind: 'message' } }],
    };
    const submit = (after: number) => send(target, signal, 'POST', `${taskId}/turns?after_turn=${after}`, body);
    let ack: number;
    try { ({ ack } = await submit(job.index - 1)); }
    catch (error) {
      // A lost reply after commit can only be replayed against the exact
      // server index. The backend checks the immutable report hash.
      if (!(error instanceof ReportError) || error.cursor !== job.index) throw error;
      ({ ack } = await submit(job.index));
    }
    signal.throwIfAborted();
    if (ack !== job.index) throw new Error('Unexpected task-report acknowledgment');
    jobs.splice(jobs.indexOf(job), 1);
    changed();
  }

  function pump(): void {
    if (!readScope() || !grant || request || wake || failures >= maxFailures) return;
    const job = jobs.find((entry) => entry.index === undefined || entry.end !== undefined);
    if (!job) return;
    const controller = request = new AbortController();
    save();
    void upload(job, grant, controller.signal).then(() => { failures = 0; }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      if (error instanceof ReportError && (error.status === 401 || error.status === 403)) {
        // Wait for a new verified grant. Do not retry policy or permission failures.
        failures = maxFailures;
        return;
      }
      if (error instanceof ReportError && error.status >= 400 && error.status < 500 && error.status !== 429) {
        jobs.splice(jobs.indexOf(job), 1);
        changed();
        return;
      }
      if (++failures < maxFailures) {
        const delay = Math.max(1000 * 2 ** (failures - 1), error instanceof ReportError ? error.delay : 0);
        wake = setTimeout(() => { wake = undefined; pump(); }, delay);
        wake.unref();
      }
    }).finally(() => {
      if (request === controller) request = null;
      pump();
    });
  }

  function finish(job: Job, outcome: Outcome, usage?: ReportedUsage): void {
    clearTimeout(idle.get(job));
    idle.delete(job);
    job.end = { at: Math.max(job.startedAt, Date.now()), outcome, ...(usage ? { usage } : {}) };
    changed();
  }

  function observe(event: TaskEvent): void {
    // Only work observed after this owner has a verified device grant may be
    // recorded. A later login cannot backfill another workspace's activity.
    if (!readScope() || !device || !localTaskId.test(event.sessionId)) return;
    const current = jobs.find((job) => job.sessionId === event.sessionId && !job.end);
    if (event.kind === 'start') {
      if (current?.key === event.key) {
        clearTimeout(idle.get(current));
        idle.delete(current);
        return;
      }
      const last = latestStarted.get(event.sessionId);
      if (last?.key === event.key) return;
      if (current) finish(current, 'interrupted');
      if (jobs.length >= maxJobs) return;
      const startedAt = Math.max(Date.now(), (last?.at ?? 0) + 1);
      latestStarted.delete(event.sessionId);
      latestStarted.set(event.sessionId, { key: event.key, at: startedAt });
      if (latestStarted.size > maxJobs) latestStarted.delete(latestStarted.keys().next().value!);
      const job = { sessionId: event.sessionId, key: event.key, startedAt,
        version: deps.version(), modelId: validModelId(event.modelId) };
      if (event.inputText?.trim()) inputs.set(job, makeReportedInput(event.inputText));
      jobs.push(job);
      changed();
    } else if (current?.key === event.key) {
      if (event.kind === 'end') finish(current, event.outcome, current.modelId ? makeReportedUsage(event.usage) : undefined);
      else if (!idle.has(current)) {
        const timer = setTimeout(() => finish(current, 'unknown'), 1000);
        timer.unref();
        idle.set(current, timer);
      }
    }
  }

  function setAuthorization(next: AlbertTaskReportingGrant | null): void {
    if (!readScope() || (grant?.accessToken === next?.accessToken && grant?.origin === next?.origin &&
        grant?.machineId === next?.machineId)) return;
    request?.abort();
    clearTimeout(wake);
    wake = undefined;
    failures = 0;
    if (next && (device?.origin !== next.origin || device?.machineId !== next.machineId)) {
      if (device) { save(); jobs = []; latestStarted.clear(); }
      device = { origin: next.origin, machineId: next.machineId };
      try { jobs = [...recoverJobs(deps.store.read(), device), ...jobs].slice(0, maxJobs); }
      catch { /* A damaged queue never blocks sign-in or model work. */ }
      changed();
    }
    grant = next;
    pump();
  }

  return { observe, setAuthorization, reset };
}

const reporter = createAlbertTaskReporter({
  ownerScope: () => ALBERT_DESKTOP_BRAND && !isAppSessionBoundaryPending() && getActiveAppSession().mode === 'local'
    ? activeOwnerScopeKey() : null,
  version: () => app.getVersion(),
  readStart: async (sessionId) => {
    const db = tryGetDbClient();
    if (!db) throw new Error('Local session metadata is not ready');
    const [row] = await db.drizzle.select({ createdAt: sessions.createdAt }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    return row?.createdAt;
  },
  fetch: (...args) => fetch(...args),
  store: {
    read: () => JSON.parse(readAtomicFileSync(userDataPath('aibert-task-reports.json')) ?? 'null') as unknown,
    write: (snapshot) => atomicWriteFileSync(userDataPath('aibert-task-reports.json'), JSON.stringify(snapshot)),
  },
});

if (ALBERT_DESKTOP_BRAND) onAppSessionInvalidated(reporter.reset);
export const setAlbertTaskReportingAuthorization = reporter.setAuthorization;

export function reportAlbertTaskEvent(session: Session, prepared: PreparedSessionEvent): void {
  const { event } = prepared;
  if (!ALBERT_DESKTOP_BRAND || session.remoteHostId || session.agentDeviceId ||
      prepared.isContinuationBoundary || event.turnScope === 'background') return;

  const key = `${event.sessionInstanceId ?? session.instanceId}:${event.sessionTurnGeneration ?? session.getTurnGeneration()}`;
  const data = event.data as { isRunning?: boolean; manualCompact?: boolean; status?: string; stopReason?: string;
    reason?: string; raw?: { status?: string }; usage?: unknown } | undefined;
  const target = { sessionId: session.id, key };
  if (event.type === 'status' && data?.isRunning === true && !data.manualCompact) {
    const modelId = getSessionProvider(session.id) === ALBERT_SERVER_MODEL_PROVIDER_ID
      ? session.model : undefined;
    reporter.observe({ ...target, kind: 'start', modelId, inputText: prepared.reportingInputText });
  } else if (prepared.shouldMarkTurnTerminalIdleAfterBroadcast) {
    const status = data?.status ?? data?.raw?.status;
    const cancelled = status === 'cancelled' || status === 'interrupted' || data?.reason === 'aborted';
    const limited = data?.reason === 'output-limit' || data?.stopReason === 'max_tokens';
    const outcome = cancelled ? 'interrupted' : limited ? 'output_limit'
      : data?.stopReason === 'max_turn_requests' ? 'max_turns'
        : event.type === 'error' || status === 'failed' ? 'error' : 'complete';
    reporter.observe({ ...target, kind: 'end', outcome, usage: event.source === 'pi' ? data?.usage : undefined });
  } else if (prepared.shouldMarkTurnStatusIdleAfterBroadcast) {
    reporter.observe({ ...target, kind: 'idle' });
  }
}
