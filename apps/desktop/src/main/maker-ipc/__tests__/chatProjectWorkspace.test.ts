import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import { expect, it, vi } from 'vitest';
import { createProjectWorkspaceApi } from '../chatProjectWorkspace.js';
import type { ChatRequest } from '../chatServerGroupCore.js';

const dialogs = vi.hoisted(() => ({ showOpenDialog: vi.fn(), showSaveDialog: vi.fn() }));
vi.mock('electron', () => ({ dialog: dialogs }));

// Unit: the workspace renderer checks cannot verify native file selection or byte delivery.
// A single selected non-ASCII filename and a short binary payload exercise the real workspace
// entry, same-origin transport and on-disk result without a running desktop window.
it('uploads a selected file and saves the unmodified workspace download', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aibert-workspace-'));
  const source = path.join(root, '预算资料.xlsx');
  const destination = path.join(root, 'saved.xlsx');
  const contents = Buffer.from([0, 255, 13, 10]);
  const origin = 'http://example.invalid';
  const groupId = '46000000-0000-4000-8000-000000000001';
  const id = '46000000-0000-4000-8000-000000000002';
  const fileUrl = `${origin}/api/v1/project-chat/v1/conversations/${groupId}/workspace/files`;
  const fetch = vi.fn(async (url: URL, options: RequestInit) => {
    expect(options.headers).toMatchObject({ Authorization: 'Bearer fixture-oauth' });
    expect(options.redirect).toBe('error');
    if (options.method === 'POST') {
      expect(url.href).toBe(fileUrl);
      expect(options.headers).toMatchObject({ 'X-Project-Filename': encodeURIComponent(path.basename(source)) });
      expect(options.body).toEqual(contents);
      return new Response(null, { status: 201 });
    }
    expect(url.href).toBe(`${fileUrl}/${id}`);
    return new Response(contents);
  });
  vi.stubGlobal('fetch', fetch);
  try {
    await fs.writeFile(source, contents);
    const request = vi.fn(async () => ({ files: [], canManage: true, maxUploadBytes: 25 * 1024 * 1024 }));
    const workspace = createProjectWorkspaceApi({
      request: request as unknown as ChatRequest, privateBaseUrl: origin + '/api/v1/project-chat', privateOrigin: origin,
      available: () => true, token: async () => 'fixture-oauth', current: () => true, scopeSignal: new AbortController().signal,
    });
    const window = {} as BrowserWindow;
    dialogs.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [source] });
    dialogs.showSaveDialog.mockResolvedValue({ canceled: false, filePath: destination });
    expect(await workspace({ groupId, action: { type: 'uploadFiles' } }, window)).toEqual({ ok: true, uploaded: 1, failed: [] });
    expect(await workspace({ groupId, action: { type: 'downloadFile', file: { id, name: path.basename(source), sizeBytes: contents.length } } }, window))
      .toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await fs.readFile(destination)).toEqual(contents);
    expect(await fs.readdir(root)).toHaveLength(2);
  } finally {
    vi.unstubAllGlobals();
    await fs.rm(root, { recursive: true, force: true });
  }
});
