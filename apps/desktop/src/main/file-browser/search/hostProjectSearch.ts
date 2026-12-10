import { randomUUID } from 'node:crypto';
import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron';
import type { SearchEvent } from '@aibert/file-browser-core';
import { HOST_PROJECT_SEARCH_STREAM_PATH } from '@aibert/maker-shared/host-channel-contract';
import type { HostDelegationConfig } from '../../host-delegation.js';
import type { DataOwnerPushStamp } from '../../../shared/dataOwnerPush.js';
import { SEARCH_INVOKE, SEARCH_PUSH } from './index.js';

interface SearchJob {
  id: string;
  controller: AbortController;
}

const MAX_FRAME_CHARS = 256 * 1024;
const ENDPOINT_TIMEOUT_MS = 35_000;

export function registerHostProjectSearch(input: {
  ipc: Pick<IpcMain, 'handle'>;
  host: HostDelegationConfig;
  owner(): DataOwnerPushStamp | null;
  assertTrusted(event: IpcMainInvokeEvent): void;
  trusted(sender: WebContents): boolean;
  request?: typeof fetch;
}) {
  const jobs = new Map<WebContents, SearchJob>();
  const observed = new WeakSet<WebContents>();

  function cancel(window: WebContents, id?: string): void {
    const job = jobs.get(window);
    if (job && (id === undefined || id === job.id)) {
      jobs.delete(window);
      job.controller.abort();
    }
  }

  function observe(window: WebContents): void {
    if (observed.has(window)) return;
    observed.add(window);
    window.once('destroyed', () => cancel(window));
    window.on('render-process-gone', () => cancel(window));
    window.on('did-start-navigation', (details, _url, inPlace, mainFrame) => {
      if ((details.isMainFrame ?? mainFrame) && !(details.isSameDocument ?? inPlace)) cancel(window);
    });
  }

  input.ipc.handle(SEARCH_INVOKE.START, async (event, args) => {
    input.assertTrusted(event);
    if (!args || typeof args.sessionId !== 'string') {
      return { ok: false, code: 'INVALID_PARAMS', message: 'Project search requires a task' };
    }
    const owner = input.owner();
    if (!owner?.dataOwnerId || !input.host.instanceId || args.remoteHostId) {
      return { ok: false, code: 'UNSUPPORTED_CAPABILITY', message: 'Project search is unavailable on this Host' };
    }
    const window = event.sender;
    observe(window);
    cancel(window);
    const id = typeof args.clientSearchId === 'string' && args.clientSearchId.length <= 80
      ? args.clientSearchId : randomUUID();
    const job = { id, controller: new AbortController() };
    jobs.set(window, job);
    const signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(ENDPOINT_TIMEOUT_MS)]);
    const current = () => {
      const live = input.owner();
      return jobs.get(window) === job && input.trusted(window) &&
        live?.dataOwnerId === owner.dataOwnerId && live.ownerGeneration === owner.ownerGeneration;
    };
    const finish = () => {
      if (jobs.get(window) === job) cancel(window);
    };

    try {
      const response = await (input.request ?? fetch)(new URL(HOST_PROJECT_SEARCH_STREAM_PATH, input.host.baseUrl), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${input.host.token}`,
          'x-aibert-host-instance': input.host.instanceId,
        },
        signal,
        redirect: 'error',
        body: JSON.stringify({
          owner, sessionId: args.sessionId, workdir: args.workdir, query: args.query,
          caseSensitive: args.caseSensitive, maxMatches: args.maxMatches,
        }),
      });
      if (!current()) {
        finish();
        return { ok: false, message: 'Project search was cancelled' };
      }
      if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('application/x-ndjson')) {
        const code = response.status === 404 || response.status === 501 ? 'UNSUPPORTED_CAPABILITY' : undefined;
        finish();
        return { ok: false, code, message: 'Project search is unavailable on this Host' };
      }

      void readSearchEvents(response.body, signal, (payload) => {
        if (!current()) return false;
        window.send(SEARCH_PUSH.EVENT, { ...payload, searchId: id });
        return true;
      }).catch(() => {
        if (current()) window.send(SEARCH_PUSH.EVENT, { type: 'error', searchId: id, message: 'Project search did not finish' });
      }).finally(finish);
      return { ok: true, searchId: id };
    } catch {
      finish();
      return { ok: false, message: 'Project search connection closed' };
    }
  });

  input.ipc.handle(SEARCH_INVOKE.CANCEL, (event, args) => {
    input.assertTrusted(event);
    if (typeof args?.searchId === 'string') cancel(event.sender, args.searchId);
    return { ok: true };
  });

  return { reset: () => { for (const window of jobs.keys()) cancel(window); } };
}

async function readSearchEvents(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  send: (event: SearchEvent) => boolean,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) throw new Error('Project search ended before a terminal frame');
      pending += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = pending.indexOf('\n')) !== -1) {
        if (end > MAX_FRAME_CHARS) throw new Error('Project search frame exceeds the size limit');
        const event = JSON.parse(pending.slice(0, end)) as SearchEvent;
        pending = pending.slice(end + 1);
        if (!event || !['match', 'end', 'error'].includes(event.type)) throw new Error('Invalid project search event');
        if (!send(event) || event.type !== 'match') return;
      }
      if (pending.length > MAX_FRAME_CHARS) throw new Error('Project search frame exceeds the size limit');
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}
