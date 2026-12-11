import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { HOST_PROJECT_SEARCH_STREAM_PATH } from '@aibert/maker-shared/host-channel-contract';
import { createHostProjectSearch } from './assembly/project-search.ts';
import { createHostServer } from './server.mjs';
import { lifoCleanup } from './test-support/cleanup.mjs';

const owner = { dataOwnerId: 'scope-example', ownerGeneration: 1 };
const token = 'fixture-token';
const instanceId = 'host-example';
const logger = { debug() {}, info() {}, warn() {}, error() {} };

async function serverFixture(t, openProjectSearch) {
  const server = createHostServer({ token, instanceId, openProjectSearch, isOwnerReady: () => true, probe: () => ({}) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const url = `http://127.0.0.1:${server.address().port}${HOST_PROJECT_SEARCH_STREAM_PATH}`;
  return (body, headers = {}, signal) => fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-aibert-host-instance': instanceId, ...headers,
    },
    body: JSON.stringify(body),
    signal,
  });
}

// Regression #17058 (integration). A loopback profile token on its own must not
// grant search to a browser, and a cancelled response must release just that search.
test('admits only the pinned native client and cancels a disconnected output stream', { timeout: 10_000 }, async context => {
  const t = lifoCleanup(context);
  let opened = 0;
  let stopped;
  const aborted = new Promise(resolve => { stopped = resolve; });
  const request = await serverFixture(t, async (_body, signal) => {
    opened += 1;
    return async send => {
      send({ type: 'match', searchId: 'host-job', relPath: 'note.txt', lineNumber: 1, lineText: 'match', submatches: [] });
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      stopped();
    };
  });
  assert.equal((await request({}, { origin: 'https://example.invalid' })).status, 403);
  assert.equal((await request({}, { 'x-aibert-host-instance': 'old-host' })).status, 409);
  assert.equal(opened, 0);
  const search = new AbortController();
  t.after(() => search.abort());
  const response = await request({}, {}, search.signal);
  assert.equal(response.status, 200);
  const frame = await response.body.getReader().read();
  assert.equal(JSON.parse(new TextDecoder().decode(frame.value)).relPath, 'note.txt');
  search.abort();
  await aborted;
  assert.equal(opened, 1);
});

test('checks the task and account before running the search, then limits real matches to the task root', { timeout: 10_000 }, async context => {
  const t = lifoCleanup(context);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'aibert-host-search-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'project');
  await mkdir(root);
  await writeFile(path.join(root, 'note.txt'), 'keyword\nordinary\n');
  await writeFile(path.join(dir, 'outside.txt'), 'keyword\n');
  if (process.platform !== 'win32') await symlink(path.join(dir, 'outside.txt'), path.join(root, 'outside-link.txt'));
  let liveOwner = owner;
  let binaryCalls = 0;
  const service = createHostProjectSearch({
    owner: () => liveOwner,
    held: () => false,
    session: async id => id === 'project-task' ? { workingDir: root } : null,
    localDevice: () => true,
    binary: () => { binaryCalls += 1; return 'rg'; },
    logger,
  });
  const request = await serverFixture(t, service.open);
  const search = { owner, sessionId: 'project-task', workdir: root, query: 'keyword', caseSensitive: true, maxMatches: 100 };
  assert.equal((await request({ ...search, workdir: dir })).status, 403);
  assert.equal((await request({ ...search, sessionId: 'different-task' })).status, 403);
  liveOwner = { ...owner, ownerGeneration: 2 };
  assert.equal((await request(search)).status, 409);
  assert.equal(binaryCalls, 0);

  if (spawnSync('rg', ['--version']).status !== 0) {
    t.diagnostic('Real scan scope is also covered by the ripgrep core flag test. ripgrep is not installed in this environment.');
    return;
  }
  liveOwner = owner;
  const result = await request(search);
  assert.equal(result.status, 200);
  const frames = (await result.text()).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(frames.filter(event => event.type === 'match').map(event => event.relPath), ['note.txt']);
  assert.equal(frames.at(-1).type, 'end');
  assert.equal(binaryCalls, 1);
});
