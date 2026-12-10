import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { RipgrepSearcher, type SearchEvent, type SearcherLogger } from '@aibert/file-browser-core';
import {
  isDataOwnerPushStamp, type DataOwnerPushStamp,
} from '../../../desktop/src/shared/dataOwnerPush.js';
import { throwIpcError } from '../../../desktop/src/main/utils/ipcValidate.js';

interface SearchSession {
  workingDir: string | null;
  remoteHostId?: string | null;
  agentDeviceId?: string | null;
  status?: string | null;
}

const MAX_SEARCHES = 8;
const SEARCH_TIMEOUT_MS = 30_000;
const MAX_RESULT_BYTES = 256 * 1024;

export function createHostProjectSearch(deps: {
  owner(): DataOwnerPushStamp | null;
  held(): boolean;
  session(id: string): Promise<SearchSession | null>;
  localDevice(id: string): boolean;
  binary(): string;
  logger: SearcherLogger;
}) {
  const active = new Set<AbortController>();
  return {
    stop() {
      for (const search of active) search.abort();
    },
    async open(raw: unknown, signal: AbortSignal) {
      if (!raw || typeof raw !== 'object') throwIpcError('INVALID_PARAMS', 'Invalid project search');
      const { owner, sessionId, workdir, query, caseSensitive, maxMatches } = raw as Record<string, unknown>;
      if (!isDataOwnerPushStamp(owner) || !owner.dataOwnerId ||
          typeof sessionId !== 'string' || !sessionId || sessionId.length > 128 ||
          typeof workdir !== 'string' || !path.isAbsolute(workdir) || workdir.includes('\0') ||
          typeof query !== 'string' || !query.trim() || query.length > 8192 || query.includes('\0') ||
          typeof caseSensitive !== 'boolean' ||
          typeof maxMatches !== 'number' || !Number.isInteger(maxMatches) || maxMatches < 1 || maxMatches > 1000) {
        throwIpcError('INVALID_PARAMS', 'Invalid project search parameters');
      }

      const current = () => {
        const live = deps.owner();
        return live !== null && live.dataOwnerId === owner.dataOwnerId &&
          live.ownerGeneration === owner.ownerGeneration;
      };
      const requireReady = () => {
        signal.throwIfAborted();
        if (!current()) throwIpcError('OWNER_CHANGED', 'Project search account changed');
        if (deps.held()) throwIpcError('PRECONDITION_FAILED', 'Project search is unavailable while the profile is in use');
      };

      requireReady();
      const task = await deps.session(sessionId);
      requireReady();
      if (task?.remoteHostId || (task?.agentDeviceId && !deps.localDevice(task.agentDeviceId))) {
        throwIpcError('UNSUPPORTED_CAPABILITY', 'This task is outside the attached Host');
      }
      if (!task?.workingDir || task.status === 'deleted' || !path.isAbsolute(task.workingDir) ||
          path.relative(task.workingDir, workdir) !== '') {
        throwIpcError('PERMISSION_DENIED', 'Search requires the task working directory');
      }
      const root = await realpath(task.workingDir).catch(() => {
        throwIpcError('PRECONDITION_FAILED', 'Project directory is unavailable');
      });
      requireReady();

      return (send: (event: SearchEvent) => boolean): Promise<void> => {
        requireReady();
        if (active.size >= MAX_SEARCHES) throwIpcError('PRECONDITION_FAILED', 'Too many active project searches');
        const searcher = new RipgrepSearcher({ rgPath: deps.binary(), logger: deps.logger, projectRootOnly: true });
        const controller = new AbortController();
        const cancelled = AbortSignal.any([signal, controller.signal]);
        active.add(controller);
        return new Promise<void>((resolve) => {
          const stop = () => {
            clearTimeout(deadline);
            active.delete(controller);
            cancelled.removeEventListener('abort', stop);
            searcher.removeListener('event', onEvent);
            searcher.cancelAll();
            resolve();
          };
          let searchId = '';
          const deadline = setTimeout(() => {
            if (!cancelled.aborted && current()) send({ type: 'error', searchId, message: 'Project search timed out' });
            stop();
          }, SEARCH_TIMEOUT_MS);
          const onEvent = (event: SearchEvent) => {
            if (cancelled.aborted || !current() || deps.held()) {
              stop();
              return;
            }
            if (event.type === 'error' || Buffer.byteLength(JSON.stringify(event)) > MAX_RESULT_BYTES) {
              send({ type: 'error', searchId, message: 'Project search could not finish' });
              stop();
              return;
            }
            if (!send(event) || event.type === 'end') stop();
          };
          cancelled.addEventListener('abort', stop, { once: true });
          searcher.on('event', onEvent);
          try { searchId = searcher.start({ workdir: root, query, caseSensitive, maxMatches }); }
          catch {
            send({ type: 'error', searchId, message: 'Project search could not start' });
            stop();
          }
        });
      };
    },
  };
}
