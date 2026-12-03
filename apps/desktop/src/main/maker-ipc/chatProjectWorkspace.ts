import { constants as openFlags } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { dialog, type BrowserWindow } from 'electron';
import { z } from 'zod';
import {
  PROJECT_MATERIAL_TITLE_MAX, PROJECT_TASK_ASSIGNEE_FILTERS, PROJECT_TASK_DESCRIPTION_MAX_BYTES, PROJECT_TASK_STATUSES,
  type ProjectWorkspaceInput, type ProjectWorkspaceResult,
} from '../../shared/botGroupChat.js';
import { safeDownloadName, saveResponseToFile } from '../utils/saveResponseToFile.js';
import { chatId, type ChatRequest } from './chatServerGroupCore.js';
import { ChatResponseError } from './chatServerErrors.js';

const revision = z.number().int().positive();
const timestamp = z.string().datetime({ offset: true });
const bytes = z.number().int().positive();
const fileName = z.string().min(1).max(510);
const taskStatus = z.enum(PROJECT_TASK_STATUSES);
const taskFields = z.object({
  title: z.string().trim().min(1).refine(title => Array.from(title).length <= PROJECT_MATERIAL_TITLE_MAX),
  description: z.string().refine(description => Buffer.byteLength(description, 'utf8') <= PROJECT_TASK_DESCRIPTION_MAX_BYTES),
  assigneeId: chatId.nullable(),
  status: taskStatus,
  dueDate: z.union([z.literal(''), z.string().date()]),
}).strict();
const task = taskFields.extend({ id: chatId, revision, updatedAt: timestamp });
const file = z.object({ id: chatId, name: fileName, sizeBytes: bytes, uploadedBy: chatId.nullable(), createdAt: timestamp });
const taskPage = z.object({ tasks: z.array(task), canManage: z.boolean(), archived: z.boolean(), nextCursor: chatId.optional() });
const filePage = z.object({ files: z.array(file), canManage: z.boolean(), maxUploadBytes: bytes, nextCursor: chatId.optional() });
const inputSchema = z.object({ groupId: chatId, action: z.discriminatedUnion('type', [
  z.object({ type: z.literal('tasks'), before: chatId.optional(), assignee: z.enum(PROJECT_TASK_ASSIGNEE_FILTERS).optional() }).strict(),
  z.object({ type: z.literal('createTask'), task: taskFields }).strict(),
  z.object({ type: z.literal('editTask'), id: chatId, task: taskFields, expectedRevision: revision }).strict(),
  z.object({ type: z.literal('moveTask'), id: chatId, status: taskStatus, expectedRevision: revision }).strict(),
  z.object({ type: z.literal('deleteTask'), id: chatId, expectedRevision: revision }).strict(),
  z.object({ type: z.literal('files'), before: chatId.optional() }).strict(),
  z.object({ type: z.literal('uploadFiles') }).strict(),
  z.object({ type: z.literal('downloadFile'), file: file.pick({ id: true, name: true, sizeBytes: true }).strict() }).strict(),
  z.object({ type: z.literal('deleteFile'), id: chatId }).strict(),
]) }).strict();

const statusCodes: Record<number, string> = {
  400: 'INVALID_INPUT', 401: 'AUTH_REQUIRED', 403: 'PERMISSION_DENIED', 404: 'NOT_FOUND',
  409: 'REVISION_CONFLICT', 413: 'FILE_TOO_LARGE', 429: 'RATE_LIMITED',
};

export type ProjectWorkspaceHandler = (input: ProjectWorkspaceInput, parent: BrowserWindow) => Promise<ProjectWorkspaceResult>;

export function createProjectWorkspaceApi(options: {
  request: ChatRequest;
  privateBaseUrl: string;
  privateOrigin?: string;
  token(): Promise<string | undefined>;
  current(): boolean;
  available(): boolean;
  scopeSignal: AbortSignal;
}): ProjectWorkspaceHandler {
  const check = () => {
    if (!options.current() || options.scopeSignal.aborted) throw new Error('OWNER_CHANGED');
  };
  const binary = async (route: string, signal: AbortSignal, upload?: { name: string; body: Uint8Array<ArrayBuffer> }) => {
    check();
    const url = new URL(`${options.privateBaseUrl}/v1${route}`);
    if (!options.privateOrigin || url.origin !== options.privateOrigin) throw new Error('INVALID_CHAT_ENDPOINT');
    const authorization = await options.token();
    check();
    if (!authorization) throw new Error('AUTH_REQUIRED');
    const headers: Record<string, string> = { Authorization: `Bearer ${authorization}` };
    if (upload) {
      headers['Content-Type'] = 'application/octet-stream';
      headers['X-Project-Filename'] = encodeURIComponent(upload.name);
    }
    const response = await fetch(url, {
      method: upload ? 'POST' : 'GET', headers, body: upload?.body,
      credentials: 'omit', redirect: 'error', signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return { errorCode: statusCodes[response.status] ?? 'REQUEST_FAILED' } as const;
    }
    return { response } as const;
  };

  return async (input, parent) => {
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) return { ok: false, errorCode: 'INVALID_INPUT' };
    if (!options.available() || !options.privateOrigin) return { ok: false, errorCode: 'UNSUPPORTED_CAPABILITY' };
    const { groupId, action } = parsed.data;
    const tasks = `/conversations/${groupId}/workspace/tasks`;
    const files = `/conversations/${groupId}/workspace/files`;
    const paged = (route: string, before?: string, assignee?: string) => {
      const params = new URLSearchParams();
      if (before) params.set('before', before);
      if (assignee && assignee !== 'all') params.set('assignee', assignee);
      return params.size ? `${route}?${params}` : route;
    };
    const signal = () => AbortSignal.any([options.scopeSignal, AbortSignal.timeout(90_000)]);
    try {
      check();
      switch (action.type) {
        case 'tasks': return { ok: true, ...taskPage.parse(await options.request(paged(tasks, action.before, action.assignee))) };
        case 'createTask': return { ok: true, task: task.parse(await options.request(tasks, 'POST', action.task)) };
        case 'editTask': return { ok: true, task: task.parse(await options.request(`${tasks}/${action.id}`, 'PATCH', { ...action.task, expectedRevision: action.expectedRevision })) };
        case 'moveTask': return { ok: true, task: task.parse(await options.request(`${tasks}/${action.id}/status`, 'PATCH', { status: action.status, expectedRevision: action.expectedRevision })) };
        case 'deleteTask': {
          await options.request(`${tasks}/${action.id}`, 'DELETE', { expectedRevision: action.expectedRevision });
          return { ok: true };
        }
        case 'files': return { ok: true, ...filePage.parse(await options.request(paged(files, action.before))) };
        case 'deleteFile': {
          await options.request(`${files}/${action.id}`, 'DELETE', {});
          return { ok: true };
        }
        case 'uploadFiles': {
          const access = filePage.parse(await options.request(files));
          if (!access.canManage) return { ok: false, errorCode: 'PERMISSION_DENIED' };
          const selection = await dialog.showOpenDialog(parent, { properties: ['openFile', 'multiSelections'] });
          check();
          if (selection.canceled) return { ok: true, cancelled: true };
          let uploaded = 0;
          const failed: Array<{ name: string; errorCode: string }> = [];
          for (const source of selection.filePaths) {
            check();
            const name = path.basename(source);
            try {
              const entry = await fs.lstat(source);
              if (!entry.isFile()) { failed.push({ name, errorCode: 'INVALID_INPUT' }); continue; }
              const handle = await fs.open(source, openFlags.O_RDONLY | (openFlags.O_NOFOLLOW ?? 0) | (openFlags.O_NONBLOCK ?? 0));
              let content: Uint8Array<ArrayBuffer>;
              try {
                const info = await handle.stat();
                if (!info.isFile() || !info.size) { failed.push({ name, errorCode: 'INVALID_INPUT' }); continue; }
                if (info.size > access.maxUploadBytes) { failed.push({ name, errorCode: 'FILE_TOO_LARGE' }); continue; }
                const buffer = Buffer.alloc(info.size + 1);
                let offset = 0;
                while (offset < buffer.length) {
                  const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
                  if (!bytesRead) break;
                  offset += bytesRead;
                }
                if (offset !== info.size) { failed.push({ name, errorCode: 'FILE_CHANGED' }); continue; }
                content = buffer.subarray(0, offset);
              } finally {
                await handle.close();
              }
              const result = await binary(files, signal(), { name, body: content });
              if (!result.response) { failed.push({ name, errorCode: result.errorCode }); continue; }
              await result.response.body?.cancel().catch(() => {});
              check();
              uploaded += 1;
            } catch {
              check();
              failed.push({ name, errorCode: 'REQUEST_FAILED' });
            }
          }
          return { ok: true, uploaded, failed };
        }
        case 'downloadFile': {
          const destination = await dialog.showSaveDialog(parent, { defaultPath: safeDownloadName(action.file.name) });
          check();
          if (destination.canceled || !destination.filePath) return { ok: true, cancelled: true };
          const result = await binary(`${files}/${action.file.id}`, signal());
          if (!result.response) return { ok: false, errorCode: result.errorCode };
          await saveResponseToFile(result.response, destination.filePath, async () => check(), action.file.sizeBytes);
          return { ok: true };
        }
      }
    } catch (error) {
      if (!options.current() || options.scopeSignal.aborted || (error instanceof Error && error.message === 'OWNER_CHANGED')) {
        return { ok: false, errorCode: 'OWNER_CHANGED' };
      }
      if (error instanceof Error && error.message === 'AUTH_REQUIRED') return { ok: false, errorCode: 'AUTH_REQUIRED' };
      if (error instanceof ChatResponseError) return { ok: false, errorCode: statusCodes[error.status] ?? 'REQUEST_FAILED' };
      return { ok: false, errorCode: 'REQUEST_FAILED' };
    }
  };
}
