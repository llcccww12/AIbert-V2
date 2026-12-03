import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { buildUserProvider } from '@aibert/model-providers';
import { CodexAgent } from '../../../../../../packages/maker-core/src/agents/codex/index.js';
import { Maker } from '../../../../../../packages/maker-core/src/maker.js';
import type { SessionMeta, SessionStorage } from '../../../../../../packages/maker-core/src/interfaces/session-storage.js';
import { AppServerHost } from '../../../../../../packages/maker-core/src/agents/codex/app-server/host.js';
import { createStdioTransport } from '../../../../../../packages/maker-core/src/agents/codex/app-server/stdioTransport.js';
import type { ThreadResumeResponse } from '../../../../../../packages/maker-core/src/agents/codex/app-server/protocol.js';
import { buildCodexProxySpawnArgs } from '../codex-gateway-config.js';
import type { Logger } from '../../../../../../packages/maker-core/src/interfaces/logger.js';

const fixture = vi.hoisted(() => ({ root: '' }));
vi.mock('electron', () => ({ app: {
  isPackaged: true, getPath: () => fixture.root, getAppPath: () => fixture.root,
}, safeStorage: { isEncryptionAvailable: () => false } }));
vi.mock('../codex-gateway-config.desktop.js', async importOriginal => ({
  ...await importOriginal<typeof import('../codex-gateway-config.desktop.js')>(),
  buildCodexGatewayBaseUrl: () => 'http://127.0.0.1:9',
}));
const logger: Logger = {
  trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {}, child: () => logger,
};
const binary = process.env.CINDY_TEST_CODEX_BINARY;

// Integration: the native app-server must emit a terminal error for an orphan
// text delta followed by empty success (#4509). Proxy-only tests cannot detect
// whether Codex retries, silently completes, or delivers the existing error.
// Output-limit regression: the production adapter must preserve the typed
// diagnosis with absent/partial text or reasoning and accept the next distinct
// input after native cleanup. Unit mocks cannot verify these native boundaries.
it.skipIf(!binary).each([
  { routeKind: 'ordinary', truncationOnly: false },
  { routeKind: 'namespaced', truncationOnly: false },
  { routeKind: 'hosted', truncationOnly: false },
  { routeKind: 'namespaced', truncationOnly: true },
])('diagnoses Responses lifecycle on $routeKind (output-limit=$truncationOnly)', async ({ routeKind, truncationOnly }) => {
  fixture.root = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-4509-'));
  const home = path.join(fixture.root, 'home');
  const codex = path.join(fixture.root, 'codex');
  const work = path.join(fixture.root, 'work');
  for (const dir of [home, codex, work]) fs.mkdirSync(dir);
  const homeSpy = vi.spyOn(os, 'homedir').mockReturnValue(home);
  const cases = truncationOnly ? ['incomplete', 'incomplete-partial', 'incomplete-reasoning'] : routeKind === 'hosted'
    ? ['orphan']
    : ['orphan', 'valid', 'done-only', 'missing-done', 'empty', 'incomplete'];
  let testCase = '';
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* drain synthetic body */ }
    if (req.method !== 'POST' || req.url !== '/v1/responses') {
      res.writeHead(404).end();
      return;
    }
    requests.push(testCase);
    const response = { id: 'resp_replay', object: 'response', model: 'probe-model' };
    const item = { id: 'msg_1', type: 'message', role: 'assistant' };
    const events: Record<string, unknown>[] = [
      { type: 'response.created', response: { ...response, status: 'in_progress' } },
    ];
    if (testCase === 'incomplete-reasoning') {
      events.push({ type: 'response.output_item.done', output_index: 0, item: {
        id: 'reasoning_1', type: 'reasoning', summary: [{ type: 'summary_text', text: 'Synthetic reasoning' }],
      } });
    }
    if (testCase === 'valid' || testCase === 'missing-done' || testCase === 'incomplete-partial') {
      events.push({ type: 'response.output_item.added', output_index: 0,
        item: { ...item, status: 'in_progress', content: [{ type: 'output_text', text: '' }] } });
    }
    if (['orphan', 'valid', 'missing-done', 'incomplete-partial'].includes(testCase)) {
      for (const delta of ['HELLO', ' WORLD']) {
        events.push({ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta });
      }
    }
    if (testCase === 'valid' || testCase === 'done-only') {
      events.push({ type: 'response.output_item.done', output_index: 0,
        item: { ...item, status: 'completed', content: [{ type: 'output_text', text: 'HELLO WORLD' }] } });
    }
    events.push(testCase.startsWith('incomplete')
      ? { type: 'response.incomplete', response: { ...response, status: 'incomplete',
          incomplete_details: { reason: 'max_output_tokens' } } }
      : { type: 'response.completed', output: [], response: { ...response, status: 'completed',
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
    res.writeHead(200, { 'content-type': 'text/event-stream' })
      .end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const catalog = await import('../active-catalog.js');
  const routing = await import('../provider-route.js');
  const proxy = await import('../codex-proxy-host.desktop.js');
  const sessions = await import('../session-provider-store.js');
  const { deriveCodexCustomProviderRoutes, buildCodexCustomProviderArgs } = await import('../codex-custom-provider-route.js');
  const { buildCodexProxySpawnArgs, CODEX_GATEWAY_PROVIDER_ID } = await import('../codex-gateway-config.js');
  const providerId = 'cprov-lifecycle-probe';
  const sessionId = 'native-lifecycle-task';
  const scope = 'native-lifecycle';
  let agent: CodexAgent | undefined;
  try {
    catalog.setCustomProviders([buildUserProvider({ id: providerId, name: 'Synthetic Responses',
      runtimes: { codex: { baseUrl: endpoint + '/v1', wireProtocol: 'openai-responses', supportsImageGeneration: routeKind === 'namespaced',
        models: [{ id: 'probe-model', name: 'Probe', contextWindow: 200000 }] } } })]);
    routing.setCustomProviderKeyReader(() => 'synthetic-key');
    if (routeKind === 'hosted') sessions.bindHostedSessionProvider(sessionId, providerId, () => true);
    else sessions.setSessionProvider(sessionId, providerId);
    const routes = deriveCodexCustomProviderRoutes(catalog.getActiveCatalog());
    let modelProviderId = CODEX_GATEWAY_PROVIDER_ID;
    let extraArgs: string[];
    if (routeKind === 'namespaced') {
      const route = routes.find(candidate => candidate.providerId === providerId);
      if (!route) throw new Error('Synthetic namespaced route is unavailable');
      modelProviderId = route.modelProviderId;
      await proxy.ensureCodexCustomContextProxyReady(scope, 'provider-oauth', routes);
      extraArgs = buildCodexCustomProviderArgs(proxy.getCodexCustomContextProxyEndpoint(scope), 'provider-oauth', routes).extraArgs;
    } else {
      proxy.setCodexProxyAuthInjection('env-key');
      await proxy.ensureCodexProxyReady();
      extraArgs = buildCodexProxySpawnArgs(proxy.getCodexProxyEndpoint(), 'env-key');
    }
    fs.writeFileSync(path.join(codex, 'config.toml'), [
      'model="probe-model"', `model_provider="${modelProviderId}"`,
      'check_for_update_on_startup=false', `chatgpt_base_url="${endpoint}"`,
      'web_search="disabled"', '[analytics]', 'enabled=false',
      '[features]', 'plugins=false', 'remote_plugin=false',
    ].join('\n'));
    const env = { HOME: home, USERPROFILE: home, CODEX_HOME: codex, TMPDIR: fixture.root,
      OPENAI_API_KEY: '', CODEX_API_KEY: '', XDT_CODEX_API_KEY: 'synthetic-placeholder',
      HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9',
      ALL_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost' };
    agent = new CodexAgent({ binaryPath: binary!, logger,
      auth: { getState: async () => ({ authenticated: true }), triggerLogin: async () => ({ authenticated: true }),
        logout: async () => {}, getAuthEnv: async () => env },
      runtimeConfig: { behaviorFlags: env }, resolveCodexLocalAuthPolicy: routing.captureCodexLocalAuthPolicy,
      prepareCodexExtraSpawnConfig: async () => ({ extraEnv: {}, codexProxyActive: true,
        extraArgs: [...extraArgs,
          '-c', `model_providers.${modelProviderId}.request_max_retries=0`,
          '-c', `model_providers.${modelProviderId}.stream_max_retries=1`],
      }),
      registerCodexSystemPromptForThread: ({ sessionId, threadId, text, ...options }) => proxy.registerComposed(sessionId, threadId, text, options),
    });
    const handle = await agent.startSession({ sessionId, providerId, model: 'probe-model', workingDir: work, makerMemoryEnabled: false });
    try {
      for (testCase of cases) {
        const collect = (async () => {
          const events = [];
          for await (const event of handle.events()) {
            events.push(event);
            if (event.type === 'done' || event.type === 'error') break;
          }
          return events;
        })();
        await handle.send({ type: 'user', content: 'Synthetic text replay' }, { throwOnStartFailure: true });
        const events = await collect;
        const terminal = events.at(-1);
        const text = events.filter(event => event.type === 'text');
        if (routeKind === 'hosted') {
          expect(text).toHaveLength(0);
          expect(terminal).toMatchObject({ type: 'done', data: { result: '' } });
        } else if (testCase === 'orphan' || testCase.startsWith('incomplete')) {
          const reason = testCase === 'orphan' ? 'output_text_delta_without_item' : 'max_output_tokens';
          expect(text.map(event => (event.data as { text: string }).text).join('')).toBe(testCase === 'incomplete-partial' ? 'HELLO WORLD' : '');
          expect(terminal).toMatchObject({
            type: 'error', data: { message: expect.stringContaining(reason), isTerminal: true, willRetry: false },
          });
          if (testCase.startsWith('incomplete')) {
            expect(terminal).toMatchObject({ data: { reason: 'output-limit' } });
          }
        } else if (testCase === 'missing-done') {
          expect(terminal).toMatchObject({ type: 'done', data: { result: '' } });
          expect(text).toMatchObject([
            { data: { text: 'HELLO', isFinal: false } },
            { data: { text: ' WORLD', isFinal: false } },
          ]);
        } else {
          const result = testCase === 'empty' ? '' : 'HELLO WORLD';
          expect(terminal).toMatchObject({ type: 'done', data: { result } });
          if (result) expect(text.at(-1)).toMatchObject({ data: { text: result, isFinal: true } });
          else expect(text).toHaveLength(0);
        }
        // Native emits error before its authoritative turn/completed. Wait for
        // that boundary before sending a distinct continuation; do not steer
        // into the failed turn or expect a paired done suppressed by the adapter.
        if (truncationOnly) await vi.waitFor(() => expect(handle.isTurnRunning?.()).toBe(false));
      }
      expect(requests).toEqual(cases);
    } finally { await handle.close(); }
  } finally {
    await agent?.dispose();
    proxy.unregister(sessionId);
    sessions.clearSessionProvider(sessionId);
    await proxy.releaseCodexCustomContextProxy(scope);
    await proxy.disposeCodexProxy();
    proxy.clearCodexProxyAuthInjection();
    routing.setCustomProviderKeyReader(() => null);
    catalog.setCustomProviders([]);
    homeSpy.mockRestore();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
}, 60_000);

// 8a3842fa, integration: save two native turns with each legacy provider ID,
// then reopen the same isolated store with today's production spawn config.
// Mocked config and RPC tests cannot prove that Codex reaches the history
// fork, hand its ID back to the task, or reopen with the full original history.
it.skipIf(!binary)('forks saved legacy-provider turns into current Codex routes with their history', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-provider-history-'));
  const providerIds = ['gateway', 'openai', 'codex', 'summary'] as const;
  const prompts = ['First message before migration', 'Last message before migration'];
  let answer = 0;
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* drain synthetic request */ }
    const response = { id: `fixture-${++answer}`, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
    const events = [
      { type: 'response.created', response },
      { type: 'response.output_item.done', item: { id: `fixture-message-${answer}`, type: 'message', role: 'assistant',
        content: [{ type: 'output_text', text: `Saved response ${answer}` }] } },
      { type: 'response.completed', response },
    ];
    res.writeHead(200, { 'content-type': 'text/event-stream' })
      .end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
  });
  const hosts: AppServerHost[] = [];
  const makers: Maker[] = [];
  const codexEnv = { PATH: process.env.PATH ?? '', HOME: root, USERPROFILE: root, CODEX_HOME: root,
    XDT_CODEX_API_KEY: 'synthetic-key', NO_PROXY: '127.0.0.1,localhost',
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) };
  const nativeConfig = ['-c', 'check_for_update_on_startup=false', '-c', 'analytics.enabled=false'];
  const rpc = vi.spyOn(AppServerHost.prototype, 'request');
  const createHost = (extraArgs: string[]) => {
    const host = new AppServerHost({ logger, clientInfo: { name: 'provider-history-fixture', version: '1' },
      createTransport: () => createStdioTransport({ binaryPath: binary!, cwd: root,
        env: codexEnv, extraArgs: [...nativeConfig, ...extraArgs],
      }),
    });
    hosts.push(host);
    return host;
  };
  try {
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    const stored = new Map<string, { threadId: string; turns: unknown }>();
    for (const id of providerIds) {
      const provider = 'cindy_' + id;
      const olderHost = createHost([
        '-c', `model_provider="${provider}"`,
        '-c', `model_providers.${provider}.name="Fixture"`,
        '-c', `model_providers.${provider}.base_url="${endpoint}"`,
        '-c', `model_providers.${provider}.wire_api="responses"`,
        '-c', `model_providers.${provider}.env_key="XDT_CODEX_API_KEY"`,
      ]);
      const saved = await olderHost.request<ThreadResumeResponse>('thread/start', {
        cwd: root, model: 'gpt-5.1-codex', modelProvider: provider,
      });
      expect(saved.modelProvider).toBe(provider);
      let completed = 0;
      let status: string | undefined;
      olderHost.subscribeThread(saved.thread.id, { turnCompleted: event => { completed++; status = event.turn.status; } });
      for (const [index, text] of prompts.entries()) {
        await olderHost.request('turn/start', {
          threadId: saved.thread.id, input: [{ type: 'text', text, text_elements: [] }],
        });
        await vi.waitFor(() => expect(completed).toBe(index + 1), { timeout: 10000 });
        expect(status).toBe('completed');
      }
      const { thread } = await olderHost.request<ThreadResumeResponse>('thread/read', { threadId: saved.thread.id, includeTurns: true });
      expect(thread.turns).toHaveLength(prompts.length);
      stored.set(id, { threadId: saved.thread.id, turns: thread.turns });
      await olderHost.shutdown();
    }

    const args = buildCodexProxySpawnArgs(endpoint, 'env-key');
    for (const [id, { threadId, turns }] of stored) {
      const taskId = `legacy-task-${id}`;
      const modelProvider = 'aibert_' + id;
      const model = 'gpt-5.1-codex';
      const taskFile = path.join(root, taskId + '.json');
      const writeTask = (meta: SessionMeta) => {
        fs.writeFileSync(taskFile, JSON.stringify(meta));
        return meta;
      };
      const readTask = (): SessionMeta => JSON.parse(fs.readFileSync(taskFile, 'utf8'));
      writeTask({ id: taskId, sdkSessionId: threadId, agentKind: 'codex', workDir: root,
        model, title: 'Legacy task', createdAt: 0, updatedAt: 0 });
      const storage: SessionStorage = {
        get: async () => readTask(),
        list: async () => [readTask()],
        update: async (_id, patch) => writeTask({ ...readTask(), ...patch }),
        create: vi.fn(async () => { throw new Error('Expected an existing task'); }),
        delete: vi.fn(async () => { throw new Error('Expected task preservation'); }),
        compareAndClearSdkSessionId: vi.fn(async () => false),
      };
      const createMaker = () => {
        const agent = new CodexAgent({
          binaryPath: binary!, logger, runtimeConfig: {},
          auth: {
            getState: async () => ({ authenticated: true }),
            triggerLogin: async () => ({ authenticated: true }),
            logout: async () => {},
            getAuthEnv: async () => codexEnv,
          },
          prepareCodexExtraSpawnConfig: async () => ({
            extraArgs: [...nativeConfig, ...args], extraEnv: {},
            codexProxyActive: true, codexDefaultModelProviderId: modelProvider,
          }),
        });
        const maker = new Maker({ agents: { codex: agent }, storage, logger });
        makers.push(maker);
        return maker;
      };
      const open = (maker: Maker) => maker.createSession({ agentKind: 'codex', id: taskId,
        workingDir: root, model, resumeSessionId: readTask().sdkSessionId, makerMemoryEnabled: false });
      const openCalls = () => rpc.mock.calls.flatMap(([method, params]) =>
        method === 'thread/resume' || method === 'thread/fork'
          ? [[method, (params as { threadId: string }).threadId]] : []);

      rpc.mockClear();
      const first = createMaker();
      await open(first);
      const forkId = readTask().sdkSessionId;
      expect(forkId).toBeTruthy();
      expect(forkId).not.toBe(threadId);
      expect(openCalls()).toEqual([['thread/resume', threadId], ['thread/fork', threadId]]);
      await first.closeSession(taskId);
      expect(await first.shutdown()).toEqual({ sessionFailures: [] });

      rpc.mockClear();
      const second = createMaker();
      await open(second);
      expect(readTask().sdkSessionId).toBe(forkId);
      expect(openCalls()).toEqual([['thread/resume', forkId]]);
      await second.closeSession(taskId);
      expect(await second.shutdown()).toEqual({ sessionFailures: [] });

      const reader = createHost(args);
      const { thread } = await reader.request<ThreadResumeResponse>('thread/read', { threadId: forkId, includeTurns: true });
      expect(thread.modelProvider).toBe(modelProvider);
      expect(thread.turns).toEqual(turns);
      expect(JSON.stringify(thread.turns)).toContain(prompts[0]);
      expect(JSON.stringify(thread.turns)).toContain(prompts[1]);
      await reader.shutdown();
    }
  } finally {
    rpc.mockRestore();
    await Promise.all(makers.map(maker => maker.shutdown()));
    await Promise.all(hosts.map(host => host.shutdown()));
    await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 60000);
