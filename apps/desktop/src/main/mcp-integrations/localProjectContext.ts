import { eq } from 'drizzle-orm';
import { getActiveDataOwnerPushStamp, isAppSessionBoundaryPending } from '../appSessionState.js';
import { tryGetDbClient } from '../localDb/client/current.js';
import { sessions, botSessionLinks } from '../localDb/schema.js';
import { isIpcError } from '../../shared/ipc-errors.js';
import { createLogger } from '../logger.js';
import type { ControlResult } from '@aibert/mcps';
import type { DbClient } from '../localDb/client/DbClient.js';
import type { DataOwnerPushStamp } from '../../shared/dataOwnerPush.js';
import { uiText } from '../uiText.js';
import { assertTaskActionCurrent, captureTaskActionSyncGuard, taskActionRevocationCode } from '../maker-ipc/taskActionAuthorization.js';
const log = createLogger('mcp/projects');
const fail = (errorCode: string, message: string) => ({ ok: false as const, errorCode, message });

const hostNotReady = () => fail('HOST_NOT_READY', uiText('ipcError.projectHostNotReady',
  'Project storage is not ready. Wait a moment and try again.'));
const preconditionFailed = () => fail('PRECONDITION_FAILED', uiText('ipcError.projectPreconditionFailed',
  'The project operation is unavailable in the current state. Refresh the project list and try again.'));

class ProjectAccountChangedError extends Error {}
const accountChanged = () => fail('ACCOUNT_CHANGED', uiText('ipcError.projectAccountChanged',
  'The active AIbert account changed. The project operation result was discarded.'));

export interface LocalProjectContext {
  client: DbClient;
  owner: DataOwnerPushStamp;
  assertCurrent: () => void;
}

/** All project operations use one captured account and validate the calling local task. */
export async function withLocalProjectContext<T extends object>(
  callerSessionId: string | undefined,
  run: (context: LocalProjectContext) => Promise<ControlResult<T, string>>,
): Promise<ControlResult<T, string>> {
  const client = tryGetDbClient();
  if (!client || isAppSessionBoundaryPending())
    return hostNotReady();
  const owner = getActiveDataOwnerPushStamp();
  const assertActionCurrent = captureTaskActionSyncGuard();
  const isCurrent = () => {
    const current = getActiveDataOwnerPushStamp();
    return (
      !isAppSessionBoundaryPending() &&
      tryGetDbClient() === client &&
      current.dataOwnerId === owner.dataOwnerId &&
      current.ownerGeneration === owner.ownerGeneration
    );
  };
  const assertCurrent = () => {
    assertActionCurrent?.();
    if (!isCurrent()) throw new ProjectAccountChangedError();
  };
  try {
    await assertTaskActionCurrent();
    // Undefined is reserved for authenticated remote host adapters; tools always bind a caller.
    if (callerSessionId !== undefined) {
      const [caller] = await client.drizzle
        .select({ id: sessions.id, remoteHostId: sessions.remoteHostId })
        .from(sessions)
        .where(eq(sessions.id, callerSessionId))
        .limit(1);
      if (!isCurrent()) return accountChanged();
      if (!caller)
        return fail('NO_SESSION_CONTEXT', 'The calling task is not available in this account.');
      if (caller.remoteHostId)
        return fail(
          'UNSUPPORTED_CAPABILITY',
          'Project registration only supports local AIbert tasks.',
        );
      // Account-generation checkpoint. Bot callers may manage projects; the
      // helper surface names the five project tools and keeps the rest of
      // control/history closed. This read must stay so an account switch during
      // the lookup still fails closed.
      await client.drizzle
        .select({ botId: botSessionLinks.botId })
        .from(botSessionLinks)
        .where(eq(botSessionLinks.sessionId, callerSessionId))
        .limit(1);
    }
    assertCurrent();
    const result = await run({ client, owner, assertCurrent });
    assertCurrent();
    return result;
  } catch (error) {
    if (error instanceof ProjectAccountChangedError) return accountChanged();
    const code = (error as NodeJS.ErrnoException)?.code;
    switch (taskActionRevocationCode(error) ?? code ?? (error instanceof Error ? error.message : undefined)) {
      case 'TASK_ACTION_AUTHORIZATION_EXPIRED':
        return fail('TASK_ACTION_AUTHORIZATION_EXPIRED', uiText('ipcError.projectActionAuthorizationExpired',
          'Task authorization expired. Send a new message to try again.'));
      case 'TASK_ACTION_AUTHORIZATION_REQUIRED':
        return fail('TASK_ACTION_AUTHORIZATION_REQUIRED', uiText('ipcError.projectActionAuthorizationRequired',
          'This action requires authorization. Send a new message to request it.'));
      case 'HOST_NOT_READY':
        return hostNotReady();
      case 'PRECONDITION_FAILED':
        return preconditionFailed();
    }
    if (isIpcError(error)) return fail(error.code, error.message);
    if (code === 'ENOENT')
      return fail('NOT_FOUND', 'Directory does not exist. Create it with your file tools first.');
    if (code === 'ENOTDIR') return fail('NOT_A_DIRECTORY', 'working_dir is not a directory.');
    log.warn('project operation failed', { error: String(error) });
    return fail('INTERNAL', 'Could not complete the project operation.');
  }
}

