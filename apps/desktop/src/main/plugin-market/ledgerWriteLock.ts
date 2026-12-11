import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';

const WAIT_LIMIT_MS = 3_000;

export class PluginMarketLedgerBusyError extends Error {
  constructor(cause: unknown) {
    super('Plugin market ledger is busy', { cause });
    this.name = 'PluginMarketLedgerBusyError';
  }
}

/** An OS-backed lock shared by the desktop, its workers, and the Node Host. */
export function acquirePluginMarketLedgerWriteLock(filePath: string, waitOnHost = true): Disposable {
  const root = path.dirname(filePath);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(root, 'ledger-write-lock.sqlite'));
  try {
    // Desktop retries asynchronously at operation admission to keep the main process responsive.
    db.exec(waitOnHost && !process.versions.electron ? 'PRAGMA busy_timeout = 3000' : 'PRAGMA busy_timeout = 0');
    db.exec('BEGIN IMMEDIATE');
  } catch (error) {
    db.close();
    const code = (error as { errcode?: number }).errcode;
    if (code === 5 || code === 6) throw new PluginMarketLedgerBusyError(error);
    throw error;
  }
  return { [Symbol.dispose]: () => db.close() };
}

export async function retryPluginMarketLedgerAdmission<T>(attempt: () => T | Promise<T>): Promise<T> {
  const deadline = performance.now() + WAIT_LIMIT_MS;
  for (;;) {
    try {
      return attempt();
    } catch (error) {
      const remaining = deadline - performance.now();
      if (!(error instanceof PluginMarketLedgerBusyError) || remaining <= 0) throw error;
      await delay(Math.min(25, remaining));
    }
  }
}
