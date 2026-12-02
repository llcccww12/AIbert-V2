import path from 'node:path';
import {
  openOrCreateFixedDirectory,
  type OpenFixedDirectoryOptions,
} from '../local-media/fixedDirectory.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import { makeSourceCheckoutPath, makeSourceRoot } from './sourcePaths.js';

/** userData comes from main, never from an IPC argument. */
export async function openMakeToolsDirectory(
  userData: string,
  options: OpenFixedDirectoryOptions,
): Promise<{ success: boolean }> {
  try {
    const opened = await openOrCreateFixedDirectory(
      path.join(makeSourceRoot(userData), 'tools'),
      options,
    );
    if (opened) return { success: true };
  } catch {
    // Do not send private filesystem paths or OS error messages over IPC.
  }
  throwIpcError('INTERNAL', 'Unable to open AIbert Make tools directory');
}

/** Open the managed Cindy source checkout directory. */
export async function openMakeSourceDirectory(
  userData: string,
  options: OpenFixedDirectoryOptions,
): Promise<{ success: boolean }> {
  try {
    const opened = await openOrCreateFixedDirectory(
      makeSourceCheckoutPath(userData),
      options,
    );
    if (opened) return { success: true };
  } catch {
    // Do not send private filesystem paths or OS error messages over IPC.
  }
  throwIpcError('INTERNAL', 'Unable to open AIbert Make source directory');
}
