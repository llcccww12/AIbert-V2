import { EventEmitter } from 'node:events';
import type { IpcMain, WebContents } from 'electron';
import { expect, it, vi } from 'vitest';
import { registerHostProjectSearch } from '../search/hostProjectSearch';

vi.mock('../search/index.js', () => ({
  SEARCH_INVOKE: { START: 'maker:search:start', CANCEL: 'maker:search:cancel' },
  SEARCH_PUSH: { EVENT: 'maker:search:event' },
}));

function fixture(request: typeof fetch) {
  const handlers = new Map<string, Parameters<IpcMain['handle']>[1]>();
  const owner = { dataOwnerId: 'account-example', ownerGeneration: 1 };
  const bridge = registerHostProjectSearch({
    ipc: { handle: (name, handler) => { handlers.set(name, handler); } },
    request,
    owner: () => ({ ...owner }),
    host: { baseUrl: 'http://127.0.0.1:12345', token: 'fixture-token', instanceId: 'host-example' },
    assertTrusted: () => {},
    trusted: () => true,
  });
  const sender = Object.assign(new EventEmitter(), { send: vi.fn() });
  const invoke = (operation: string, args: unknown, window = sender) =>
    handlers.get(`maker:search:${operation}`)!({ sender: window as unknown as WebContents } as never, args);
  const start = () => invoke('start', {
    sessionId: 'task-fixture', clientSearchId: 'window-job', workdir: '/workspace', query: 'needle',
    caseSensitive: false, maxMatches: 10,
  });
  return { ...bridge, owner, sender, start, invoke };
}

const terminal = JSON.stringify({ type: 'end', searchId: 'host-id', totalMatches: 0, totalFiles: 0, truncated: false }) + '\n';

// Regression #17058 (standard). Events must keep the requesting renderer's id,
// even when a terminal frame appears without any match before it.
it('delivers a Host terminal frame to the originating renderer using its search id', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(terminal, {
    headers: { 'content-type': 'application/x-ndjson' },
  }));
  const ui = fixture(request);
  expect(await ui.start()).toEqual({ ok: true, searchId: 'window-job' });
  await vi.waitFor(() => expect(ui.sender.send).toHaveBeenCalledExactlyOnceWith('maker:search:event',
    expect.objectContaining({ type: 'end', searchId: 'window-job' })));
  expect(request.mock.calls[0]?.[1]).toEqual(expect.objectContaining({
    redirect: 'error',
    body: expect.stringContaining('"sessionId":"task-fixture"'),
  }));
});

it('ignores cancellation from a different renderer and aborts the requesting renderer on close', async () => {
  const body = new ReadableStream<Uint8Array>();
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, {
    headers: { 'content-type': 'application/x-ndjson' },
  }));
  const ui = fixture(request);
  await ui.start();
  const signal = request.mock.calls[0]?.[1]?.signal;
  const other = Object.assign(new EventEmitter(), { send: vi.fn() });
  await ui.invoke('cancel', { searchId: 'window-job' }, other);
  expect(signal?.aborted).toBe(false);
  ui.sender.emit('destroyed');
  expect(signal?.aborted).toBe(true);
  expect(ui.sender.send).not.toHaveBeenCalled();
});

it('reports unsupported capability when an older Host lacks the endpoint', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 404 }));
  const ui = fixture(request);
  expect(await ui.start()).toEqual(expect.objectContaining({ ok: false, code: 'UNSUPPORTED_CAPABILITY' }));
  expect(ui.sender.send).not.toHaveBeenCalled();
});
