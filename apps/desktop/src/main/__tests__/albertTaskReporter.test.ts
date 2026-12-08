import { afterEach, describe, expect, it, vi } from 'vitest';
import { attributeAlbertPiSession } from '../albertTaskIdentity.js';
import { createAlbertTaskReporter } from '../albertTaskReporter.js';
import { ALBERT_SERVER_MODEL_PROVIDER_ID } from '../../shared/albertServerUrl.js';

const sessionId = '00000000-0000-4000-8000-000000000001';
const key = 'instance:1';
const modelId = '00000000-0000-4000-8000-000000000003';
const grant = { origin: 'https://private.example.test', machineId: '00000000-0000-4000-8000-000000000002', accessToken: 'fake' };

function fixture(saved?: unknown) {
  let scope: string | null = 'local:1';
  let stored: unknown = saved;
  const fetch = vi.fn<typeof globalThis.fetch>();
  const write = vi.fn((next) => { stored = structuredClone(next); });
  const reporter = createAlbertTaskReporter({
    ownerScope: () => scope,
    version: () => '1.0.0',
    readStart: async () => 1_700_000_000_000,
    fetch,
    store: { read: () => stored, write },
  });
  return { ...reporter, fetch, write, changeScope: (next: string | null) => { scope = next; } };
}

const ack = (index: number) => Response.json({ acked_turn: index });
const body = (request?: RequestInit) => JSON.parse(String(request?.body));

afterEach(() => vi.useRealTimers());

// The reporting API must retain the same real task ID and exact immutable turn
// through flapping connectivity, without exporting content or reusing grants.
// The existing event pipeline tests exercise local visibility only. These unit
// cases inject transport/journal ports to reach the cross-system boundaries.
describe('AIbert task reporting', () => {
  // Unit: the user's text is gated by this server and never written to the local journal.
  it.each([true, false, undefined])('uploads authored text only with explicit server permission (%s)', async (allowed) => {
    const reporter = fixture();
    const text = '甲'.repeat(2730) + '😊尾';
    reporter.fetch.mockResolvedValueOnce(Response.json({ acked_turn: 0, record_input_text: allowed }))
      .mockResolvedValueOnce(ack(1));
    reporter.setAuthorization(grant);
    reporter.observe({ kind: 'start', sessionId, key, inputText: text });
    reporter.observe({ kind: 'end', sessionId, key, outcome: 'complete' });
    await vi.waitFor(() => expect(reporter.fetch).toHaveBeenCalledTimes(2));
    expect(body(reporter.fetch.mock.calls[1]?.[1]).turns[0].input).toEqual(allowed
      ? { kind: 'message', text: '甲'.repeat(2730), text_truncated: true }
      : { kind: 'message' });
    expect(JSON.stringify(reporter.write.mock.calls)).not.toContain('甲');
    reporter.reset();
  });

  it('reports the actual task as running and then completed, using metadata only', async () => {
    const reporter = fixture();
    reporter.fetch.mockResolvedValueOnce(ack(0)).mockResolvedValueOnce(ack(1));
    reporter.setAuthorization(grant);
    reporter.observe({ kind: 'start', sessionId, key });

    await vi.waitFor(() => expect(reporter.fetch).toHaveBeenCalledOnce());
    const [url, start] = reporter.fetch.mock.calls[0]!;
    expect(url).toBe(`${grant.origin}/api/v1/sessions/${sessionId}`);
    expect(start).toMatchObject({ method: 'PUT', redirect: 'error', headers: { 'X-MAI-Machine-ID': grant.machineId } });
    expect(body(start)).toEqual({ activity: 'running', state_seq: expect.any(Number), session_type: 'conversation',
      started_at: '2023-11-14T22:13:20.000Z', client: { type: 'desktop', machine_id: grant.machineId, version: '1.0.0' } });

    reporter.observe({ kind: 'end', sessionId, key: 'older-instance:1', outcome: 'error' });
    reporter.observe({ kind: 'idle', sessionId, key });
    reporter.observe({ kind: 'end', sessionId, key, outcome: 'complete' });
    await vi.waitFor(() => expect(reporter.fetch).toHaveBeenCalledTimes(2));
    const [endUrl, end] = reporter.fetch.mock.calls[1]!;
    expect(endUrl).toBe(`${url}/turns?after_turn=0`);
    expect(body(end)).toEqual({ facts_version: 1, snapshots: [{ snapshot_id: expect.any(String), items: [] }],
      turns: [{ turn_index: 1, input_seq: 1, started_at: expect.any(String), ended_at: expect.any(String),
        resources_snapshot_id: expect.any(String), input: { kind: 'message' }, stop_reason: 'complete' }] });
    await vi.waitFor(() => expect(reporter.write).toHaveBeenLastCalledWith(expect.objectContaining({ jobs: [] })));
    reporter.observe({ kind: 'start', sessionId, key });
    await Promise.resolve();
    expect(reporter.fetch).toHaveBeenCalledTimes(2);
    reporter.reset();
  });

  it('replays a committed turn verbatim using the returned cursor after a lost reply', async () => {
    const reporter = fixture();
    reporter.fetch.mockResolvedValueOnce(ack(4)).mockResolvedValueOnce(Response.json({
      error: { code: 'cursor_mismatch', references: { acked_turn: 5 } },
    }, { status: 409 })).mockResolvedValueOnce(ack(5));
    reporter.setAuthorization(grant);
    // Unit: the exact enterprise model must survive cursor recovery for admin
    // attribution. Earlier lifecycle coverage only exercised unlabelled turns.
    reporter.observe({ kind: 'start', sessionId, key, modelId });
    reporter.observe({ kind: 'end', sessionId, key, outcome: 'error',
      usage: { inputTokens: 5, outputTokens: 4, cacheReadTokens: 10, cacheCreationTokens: 2, costUsd: 1 } });
    await vi.waitFor(() => expect(reporter.fetch).toHaveBeenCalledTimes(3));
    expect(String(reporter.fetch.mock.calls[1]?.[0])).toMatch(/after_turn=4$/);
    expect(String(reporter.fetch.mock.calls[2]?.[0])).toMatch(/after_turn=5$/);
    expect(body(reporter.fetch.mock.calls[0]?.[1]).model_id).toBe(modelId);
    expect(body(reporter.fetch.mock.calls[1]?.[1]).turns[0].model_id).toBe(modelId);
    expect(body(reporter.fetch.mock.calls[1]?.[1]).turns[0].usage).toEqual({
      input_tokens: 17, output_tokens: 4, cache_read_input_tokens: 10, cache_creation_input_tokens: 2,
    });
    expect(reporter.fetch.mock.calls[2]?.[1]?.body).toBe(reporter.fetch.mock.calls[1]?.[1]?.body);
    reporter.reset();
  });

  it('uses the same session ID in enterprise inference and reporting, scoped to the enterprise endpoint', async () => {
    const localId = 'local-task';
    const provider = {
      id: ALBERT_SERVER_MODEL_PROVIDER_ID, name: 'AIbert', baseUrl: grant.origin + '/v1',
      models: [
        { id: modelId },
        { id: 'anthropic', baseUrl: grant.origin },
        { id: 'external', baseUrl: 'https://external.example.test/v1' },
      ],
    };
    const reporter = fixture();
    reporter.fetch.mockResolvedValueOnce(ack(0));
    reporter.setAuthorization(grant);
    reporter.observe({ kind: 'start', sessionId: localId, key, modelId });
    await vi.waitFor(() => expect(reporter.fetch).toHaveBeenCalledOnce());

    const result = attributeAlbertPiSession({ providers: [provider], env: {} }, localId, grant);
    const reportedId = String(reporter.fetch.mock.calls[0]?.[0]).split('/').at(-1);
    const attribution = { 'X-MAI-Session-ID': reportedId, 'X-MAI-Session-Attribution': 'optional' };
    expect(result.providers[0]?.models.map(model => model.headers)).toEqual([
      attribution, attribution, undefined,
    ]);
    expect(provider.models[0]).not.toHaveProperty('headers');
    reporter.reset();
  });

  it('recovers an accepted running task as interrupted after a process restart', async () => {
    const startedAt = 1_700_000_001_000;
    const stored = { origin: grant.origin, machineId: grant.machineId,
      jobs: [{ sessionId, key, startedAt, version: '1.0.0', index: 1 }] };
    const reporter = fixture(stored);
    reporter.fetch.mockResolvedValueOnce(ack(1));
    reporter.setAuthorization(grant);
    await vi.waitFor(() => expect(reporter.fetch).toHaveBeenCalledOnce());
    const [url, request] = reporter.fetch.mock.calls[0]!;
    expect(url).toBe(`${grant.origin}/api/v1/sessions/${sessionId}/turns?after_turn=0`);
    const [turn] = body(request).turns;
    expect(turn.stop_reason).toBe('interrupted');
    expect(turn).not.toHaveProperty('model_id');
    expect(turn.started_at).toBe(turn.ended_at);
    reporter.reset();
  });

  it('cancels outgoing requests on owner change and retains no sendable data for another device', async () => {
    const reporter = fixture();
    const response = Promise.withResolvers<Response>();
    reporter.fetch.mockImplementationOnce(() => response.promise);
    reporter.setAuthorization(grant);
    reporter.observe({ kind: 'start', sessionId, key });
    await vi.waitFor(() => expect(reporter.fetch).toHaveBeenCalledOnce());

    reporter.changeScope('local:2');
    reporter.setAuthorization({ ...grant, machineId: '00000000-0000-4000-8000-000000000003' });
    expect(reporter.fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    response.resolve(ack(0));
    reporter.observe({ kind: 'end', sessionId, key, outcome: 'complete' });
    await vi.waitFor(() => expect(reporter.write).toHaveBeenLastCalledWith(expect.objectContaining({ jobs: [] })));
    expect(reporter.fetch).toHaveBeenCalledTimes(1);
    reporter.reset();
  });

  it('does not backfill turns observed before the device was verified', async () => {
    const reporter = fixture();
    reporter.observe({ kind: 'start', sessionId, key });
    reporter.observe({ kind: 'end', sessionId, key, outcome: 'complete' });
    reporter.setAuthorization(grant);
    await vi.waitFor(() => expect(reporter.write).toHaveBeenCalledWith(expect.objectContaining({ jobs: [] })));
    expect(reporter.fetch).not.toHaveBeenCalled();
    reporter.reset();
  });
});
