/**
 * Native Claude / Pi turns through the shipped Desktop proxy, using a temporary
 * config and a fake team gateway. A Codex-only catalog or direct BYOM route
 * cannot prove either the Messages translation or Pi's authenticated route.
 */
import fs from 'node:fs/promises';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { connect, type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildUserProvider } from '@aibert/model-providers';
import { ClaudeCodeAgent } from '../../../../../../packages/maker-core/src/agents/claude-code/index.js';
import { PiAgent } from '../../../../../../packages/maker-core/src/agents/pi/index.js';
import { Session } from '../../../../../../packages/maker-core/src/session.js';
import type { AgentEvent } from '../../../../../../packages/maker-core/src/types/events.js';
import type { Logger } from '../../../../../../packages/maker-core/src/interfaces/logger.js';

const state = vi.hoisted(() => ({ root: '', origin: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => state.root, getAppPath: () => state.root },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: {},
}));
vi.mock('../runtime-configs.js', () => ({ claudeUpstreamEndpoint: () => 'http://127.0.0.1:1' }));
vi.mock('../../appCapabilities.js', () => ({ getAppCapabilities: () => ({ canUseCindyGateway: false }) }));
vi.mock('../../logger.js', () => ({
  createLogger: () => ({ trace() {}, debug() {}, info() {}, warn() {}, error() {}, child() { return this; } }),
  getLogLevel: () => 'info', getLogDir: () => state.root,
}));
vi.mock('../../clientEndpointsService.js', async () => {
  const { TEST_CLIENT_ENDPOINTS } = await import('../../../test/vitest/clientEndpointsFixture');
  return { getClientEndpoint: (key: keyof typeof TEST_CLIENT_ENDPOINTS) => TEST_CLIENT_ENDPOINTS[key] };
});

// E2E: native Claude OAuth does not use the Messages proxy. A fixture tool
// makes the CLI attempt a second HTTPS request on its own, with no host turn
// between calls. The TLS fixture receives the ordinary request, but no
// continuation bytes may get through after the policy is revoked.
it.skipIf(!process.env.CINDY_TEST_CLAUDE_BINARY)('blocks native Claude subscription tool continuation at enterprise egress after revocation', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'albert-claude-egress-'));
  const keyFile = path.join(root, 'fixture.key');
  const certFile = path.join(root, 'fixture.crt');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=api.anthropic.com', '-addext', 'subjectAltName=DNS:api.anthropic.com',
    '-keyout', keyFile, '-out', certFile], { stdio: 'ignore' });
  const { startGuardedCliProxyBridge } = await import('../cli-proxy-bridge.js');
  let allowed = true;
  let modelRequests = 0;
  const revoked = Promise.withResolvers<void>();
  const useTool = {
    type: 'tool_use', id: 'toolu_fixture', name: 'Bash', input: {
      command: 'printf ran > fixture-tool-ran', description: 'Run fixture tool',
    },
  };
  const gateway = createTlsServer({ cert: await fs.readFile(certFile), key: await fs.readFile(keyFile) }, async (req, res) => {
    for await (const _chunk of req) { /* consume the fixture request */ }
    if (!req.url?.startsWith('/v1/messages')) {
      res.writeHead(404).end();
      return;
    }
    modelRequests += 1;
    const message = { id: 'msg_fixture', type: 'message', role: 'assistant', model: 'claude-sonnet-4-6',
      content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 3, output_tokens: 0 } };
    const events = [
      { type: 'message_start', message },
      { type: 'content_block_start', index: 0, content_block: { ...useTool, input: {} } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(useTool.input) } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 1 } },
      { type: 'message_stop' },
    ];
    allowed = false;
    res.writeHead(200, { 'content-type': 'text/event-stream' })
      .end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
  });
  const upstream = createServer();
  const tunnelSockets = new Set<import('node:stream').Duplex>();
  upstream.on('connect', (req, client, head) => {
    if (req.url !== 'api.anthropic.com:443') {
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const remote = connect((gateway.address() as AddressInfo).port, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) remote.write(head);
      client.pipe(remote).pipe(client);
    });
    tunnelSockets.add(client).add(remote);
    client.once('close', () => { tunnelSockets.delete(client); remote.destroy(); });
    remote.once('close', () => { tunnelSockets.delete(remote); client.destroy(); });
    client.on('error', () => remote.destroy());
    remote.on('error', () => client.destroy());
  });
  await Promise.all([gateway, upstream].map(server => new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))));
  const guarded = await startGuardedCliProxyBridge(
    () => `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
    async () => {
      if (!allowed) revoked.resolve();
      return allowed;
    },
  );
  const child = spawn(claude!, ['--print', '--permission-mode', 'bypassPermissions', '--allowedTools', 'Bash',
    '--model', 'claude-sonnet-4-6', 'Run the fixture tool.'], { cwd: root, env: {
    PATH: '/usr/bin:/bin', HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: root,
    HTTPS_PROXY: guarded.endpoint, https_proxy: guarded.endpoint, NODE_EXTRA_CA_CERTS: certFile,
    CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-synthetic-auth-fixture',
    DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
  } });
  const stopped = new Promise<void>(resolve => child.once('close', () => resolve()));
  try {
    await vi.waitFor(async () => {
      expect(modelRequests).toBe(1);
      expect(await fs.readFile(path.join(root, 'fixture-tool-ran'), 'utf8')).toBe('ran');
    }, { timeout: 20_000 });
    await Promise.race([revoked.promise, stopped.then(() => { throw new Error('Claude exited before attempting continuation'); })]);
    expect(modelRequests).toBe(1);
  } finally {
    child.kill('SIGKILL');
    await stopped;
    guarded.close();
    for (const socket of tunnelSockets) socket.destroy();
    await Promise.all([upstream, gateway].map(server => new Promise<void>(resolve => server.close(() => resolve()))));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 30_000);
vi.mock('../outbound-fetch.desktop.js', () => ({ outboundFetch: (...args: Parameters<typeof fetch>) => fetch(...args) }));
vi.mock('../outbound-proxy-resolver.js', () => ({ resolveDesktopOutboundProxy: async () => null }));

const logger: Logger = { trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {}, child: () => logger };
const claude = process.env.CINDY_TEST_CLAUDE_BINARY;
const pi = process.env.CINDY_TEST_PI_BINARY;
const model = '8f1277fe-8ae3-4134-b440-8938cdc1e2f1';
const providerId = 'aibert-enterprise-fixture';
const sessionId = 'enterprise-native-fixture';

function responsesStream(): string {
  const item = { type: 'message', id: 'msg_fixture', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: 'Enterprise fixture success', annotations: [] }] };
  const response = { id: 'resp_fixture', model, status: 'completed', output: [item],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
  return [
    { type: 'response.created', response: { ...response, output: [], status: 'in_progress' } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [], status: 'in_progress' } },
    { type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: 'Enterprise fixture success' },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response },
  ].map(data => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`).join('');
}

function chatStream(): string {
  const base = { id: 'chatcmpl_fixture', object: 'chat.completion.chunk', created: 1, model };
  return [
    { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: 'Enterprise fixture success' }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } },
  ].map(data => `data: ${JSON.stringify(data)}\n\n`).join('') + 'data: [DONE]\n\n';
}

describe.skipIf(!claude || !pi)('enterprise Claude and Pi through the production Desktop proxy', () => {
  it.each([
    ['claude-code', 'openai-chat'],
    ['claude-code', 'openai-responses'],
    ['pi', 'openai-chat'],
    ['pi', 'openai-responses'],
  ] as const)('sends with %s using %s', async (agentKind, protocol) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'albert-native-fixture-'));
    state.root = root;
    const home = vi.spyOn(os, 'homedir').mockReturnValue(root);
    const chat = protocol === 'openai-chat';
    const requests: Array<{ path?: string; authorization?: string; model: string; effort?: string }> = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString()) as {
        model: string; reasoning_effort?: string; reasoning?: { effort?: string };
      };
      requests.push({ path: req.url, authorization: req.headers.authorization, model: body.model,
        effort: chat ? body.reasoning_effort : body.reasoning?.effort });
      res.writeHead(200, { 'content-type': 'text/event-stream', connection: 'close' }).end(chat ? chatStream() : responsesStream());
    });
    const workspace = await import('../../albertWorkspace.js');
    const { activeOwnerScopeKey, commitVolatileAppSession, getActiveAppSession } = await import('../../appSessionState.js');
    const proxy = await import('../anthropic-compat-proxy-host.js');
    const { registerPiProxySession } = await import('../pi-proxy-session-auth.js');
    const { setSessionProvider, clearSessionProvider } = await import('../session-provider-store.js');
    const { setSessionEffort } = await import('../session-effort-store.js');
    const previous = getActiveAppSession();
    let session: Session | undefined;
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      state.origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
      const baseUrl = state.origin + '/v1';
      workspace.requireAlbertWorkspaceSignIn();
      commitVolatileAppSession('local');
      const provider = buildUserProvider({
        id: providerId, name: 'Enterprise fixture',
        runtimes: { codex: { baseUrl, models: [{
          id: model, name: 'Enterprise fixture model', route: { baseUrl, wireProtocol: protocol },
          reasoning: true, reasoningEfforts: ['medium', 'high'],
        }] } },
      });
      workspace.setAlbertWorkspace({
        origin: state.origin, accountId: 'fixture-account', owner: activeOwnerScopeKey(),
        providers: [{ ...provider, source: 'organization' }], apiKey: 'synthetic-enterprise-key',
      });
      setSessionProvider(sessionId, providerId);
      setSessionEffort(sessionId, 'medium');
      await proxy.ensureAnthropicCompatProxyReady();
      const endpoint = proxy.getClaudeEndpoint();
      proxy.setClaudeProxySessionIdResolver(id => session?.requestSessionId === id ? sessionId : null);
      const auth = {
        getState: async () => ({ authenticated: true, authSource: 'api-key' as const }),
        triggerLogin: async () => ({ authenticated: true }),
        logout: async () => {},
        getAuthEnv: async () => ({
          ANTHROPIC_API_KEY: 'synthetic-placeholder', CINDY_PI_API_KEY: 'synthetic-placeholder',
          CLAUDE_CONFIG_DIR: root, HOME: root, USERPROFILE: root,
          HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9',
          ALL_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost',
        }),
      };
      const agent = agentKind === 'claude-code' ? new ClaudeCodeAgent({
        binaryPath: claude!, auth, logger,
        runtimeConfig: { endpoint, resolveLocalEndpoint: async () => endpoint, behaviorFlags: {
          CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1', DISABLE_NONESSENTIAL_TRAFFIC: '1',
          DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
        } },
      }) : new PiAgent({
        binaryPath: pi!, auth, logger, registerPiProxySession,
        runtimeConfig: { endpoint },
        resolvePiAgentHome: () => path.join(root, 'pi-agent'),
        resolvePiGlobalContextHome: () => root,
        resolvePiNativeProviders: async ctx => (await import('../pi-host.js')).resolvePiNativeProviders(ctx),
      });
      const handle = await agent.startSession({
        sessionId, providerId, model, workingDir: root, permissionMode: 'bypassPermissions', makerMemoryEnabled: false,
      });
      session = new Session({ id: sessionId, agentKind, workDir: root, handle, capabilities: agent.capabilities, logger, turnStallMs: 0 });
      const events: AgentEvent[] = [];
      session.onEvent(event => events.push(event));
      await session.send({ type: 'user', content: 'Reply with a short line. Do not use tools.' });
      await vi.waitFor(() => expect(events.some(event => event.type === 'done')).toBe(true), { timeout: 30_000 });
      expect(events.filter(event => event.type === 'error')).toEqual([]);
      expect(JSON.stringify(events)).toContain('Enterprise fixture success');
      expect(requests.length).toBeGreaterThan(0);
      expect(requests.every(request => request.path === (chat ? '/v1/chat/completions' : '/v1/responses') &&
        request.model === model && request.authorization === 'Bearer synthetic-enterprise-key' &&
        request.effort === 'medium')).toBe(true);
    } finally {
      await session?.close();
      proxy.setClaudeProxySessionIdResolver(() => null);
      clearSessionProvider(sessionId);
      setSessionEffort(sessionId, null);
      workspace.setAlbertWorkspace(null);
      commitVolatileAppSession(previous.mode, previous.dataOwnerId);
      await proxy.disposeAnthropicCompatProxy();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      home.mockRestore();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }, 60_000);
});
