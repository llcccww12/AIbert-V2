// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, Link, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/react';
import type { ProviderView } from '@aibert/model-providers';
import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog-provider';
import { __resetForTest, getDraft } from '@/state/newMakerDraft';
import { makerChatStore } from '@/lib/makerChatStore';
import { NewMakerDraftRoute } from '../NewMakerDraftRoute';

const host = vi.hoisted(() => ({
  providers: [] as ProviderView[],
  codexBinaryReady: true,
  agentStatus: vi.fn(),
  refreshModels: vi.fn(),
  createSession: vi.fn(),
  editor: null as Editor | null,
}));

vi.mock('@/contexts/AuthContext', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/contexts/AuthContext')>(),
  useAuth: () => ({ dataOwnerId: null, dataOwnerGeneration: 0 }),
}));
vi.mock('@/contexts/WorktreeContext', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/contexts/WorktreeContext')>(),
  useRefreshWorktreeForSession: () => vi.fn(),
}));
vi.mock('@/hooks/useCCSessions', () => ({
  useCCSessions: () => ({ createSession: host.createSession, sessions: [] }),
}));
vi.mock('@/hooks/useProviders', () => ({
  useProviders: () => ({ providers: host.providers, providerOrder: [], loading: false }),
}));
vi.mock('@/hooks/useAvailableAgents', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/hooks/useAvailableAgents')>(),
  useAvailableAgents: () => ({ availableVendors: registeredVendors, loaded: true, loading: false }),
}));
vi.mock('@/voice-input/useVoiceInput', () => ({
  useVoiceInput: (editor: Editor | null) => {
    host.editor = editor;
    return { state: 'idle', isListening: false, isBusy: false, draftText: '' };
  },
}));
vi.mock('react-i18next', async (importOriginal) => {
  const translation = {
    t: (key: string) => key,
    i18n: { language: 'en', resolvedLanguage: 'en' },
  };
  return {
    ...await importOriginal<typeof import('react-i18next')>(),
    useTranslation: () => translation,
  };
});

const registeredVendors = new Set(['cc', 'codex']);
const noOp = () => {};
const bridge: object = new Proxy({}, {
  get: (_target, key) => {
    if (key === 'getDataSnapshot') return () => { throw new Error('test bridge unavailable'); };
    if (key === 'providerShare') return undefined;
    if (key === 'projectAliases') return { list: async () => [], onChanged: () => noOp };
    if (key === 'modelGroups') return { get: async () => ({ routes: [] }) };
    if (key === 'getState') return async () => ({ effectiveEnabled: false });
    if (key === 'listAvailableAgents') return async () => ['claude-code', 'codex'];
    if (key === 'uiPrompts' || key === 'listPickerModels') return async () => [];
    if (key === 'requestProviderModelsAutoRefresh') return host.refreshModels;
    if (key === 'getStatus') return host.agentStatus;
    if (key === 'listProviders') return async () => ({ providers: host.providers });
    if (key === 'setGlobalShortcut') return async () => ({ ok: true });
    if (key === 'listSync') return () => ({ ghosts: [] });
    if (key === 'platform') return 'darwin';
    if (key === 'then') return undefined;
    if (String(key).startsWith('on')) return () => noOp;
    return new Proxy(() => Promise.resolve(undefined), {
      get: (_function, nested) => Reflect.get(bridge, nested),
    });
  },
});

function SettingsDestination() {
  const { search } = useLocation();
  return <div>{search}<Link to="/cc-agent/new">Back to draft</Link></div>;
}

function renderHome() {
  render(
    <MemoryRouter initialEntries={['/cc-agent/new']}>
      <ConfirmDialogProvider>
        <Routes>
          <Route path="/cc-agent/new" element={<NewMakerDraftRoute />} />
          <Route path="/settings" element={<SettingsDestination />} />
          <Route path="/cc-agent/:id" element={<div>Created task</div>} />
        </Routes>
      </ConfirmDialogProvider>
    </MemoryRouter>,
  );
}

async function openPicker() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'newChat.modelSelector.source.connect' }));
  });
}

beforeEach(() => {
  __resetForTest();
  host.providers = [];
  host.codexBinaryReady = true;
  host.agentStatus.mockImplementation(async (agent: string) => ({
    binaryReady: agent === 'codex' ? host.codexBinaryReady : true,
    authReady: true,
  }));
  host.createSession.mockReset();
  host.refreshModels.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal('electronAPI', bridge);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const openai: ProviderView = {
  id: 'openai',
  name: 'OpenAI',
  source: 'builtin',
  auth: { method: 'oauth' },
  agents: ['codex'],
  routing: { codex: { upstream: 'https://openai.example', authStrategy: 'oauth-passthrough' } },
  models: {
    codex: [{ id: 'gpt-5.4', name: 'GPT-5.4', contextWindow: 272000, efforts: ['high'], defaultEffort: 'high' }],
  },
  connected: true,
};

// Unit / 0.1.24 homepage regression. Picker-only tests miss the draft's
// submission tuple. The route, composer and picker stay real, with the host simulated.
it('submits the first task with the Codex model chosen from a default Claude draft', async () => {
  host.providers = [openai];
  host.createSession.mockImplementation(async (args) => ({ ...args, workingDir: '/test-dialogue' }));
  const send = vi.spyOn(makerChatStore, 'sendMessage').mockResolvedValue(true);
  renderHome();
  expect(getDraft().vendor).toBe('cc');
  await openPicker();
  const search = screen.getByRole('textbox', { name: 'newChat.modelSelector.search.placeholderAll' });
  fireEvent.change(search, { target: { value: 'no-such-model' } });
  expect(screen.getByText('newChat.modelSelector.search.noResults')).toBeTruthy();
  fireEvent.change(search, { target: { value: '' } });

  await act(async () => {
    fireEvent.click(screen.getByRole('option', { name: /GPT-5.4/ }));
  });

  await act(async () => { host.editor!.commands.insertContent('First task'); });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'newChat.sendButton.send' }));
  });
  await waitFor(() => expect(send).toHaveBeenCalledWith(
    expect.any(String), 'First task', 'gpt-5.4', 'high', expect.any(String),
    '/test-dialogue', undefined, undefined, expect.any(Object),
  ));
  expect(host.createSession).toHaveBeenCalledWith(expect.objectContaining({
    agentKind: 'codex', model: 'gpt-5.4', providerId: 'openai',
  }), expect.any(Function));
});

// A connected provider that declares the current engine but has no chat models
// previously suppressed the recovery card and showed the search-empty state.
it.each(['no connections', 'connected empty catalogs'])(
  'opens provider settings from the empty homepage (%s)',
  async (state) => {
    const disconnected = state === 'no connections';
    if (!disconnected) host.providers = [{ ...openai, models: { codex: [] } }];
    if (state === 'connected empty catalogs') host.providers.push({
      id: 'xd',
      name: 'AIbert AI',
      source: 'builtin',
      auth: { method: 'apiKey' },
      agents: ['claude-code'],
      routing: { 'claude-code': { upstream: 'https://gateway.example', authStrategy: 'gateway-key' } },
      models: { 'claude-code': [] },
      connected: true,
    });
    renderHome();
    await openPicker();
    expect(screen.queryByText('newChat.modelSelector.search.noResults')).toBeNull();
    if (!disconnected) {
      expect(screen.getByText('settings.auxiliaryModels.noResults')).toBeTruthy();
      expect(screen.queryByText('newChat.modelSelector.source.emptyDesc')).toBeNull();
    }
    fireEvent.click(screen.getByRole('button', {
      name: disconnected ? 'newChat.modelSelector.source.connectCta' : 'newChat.modelSelector.source.manage',
    }));
    expect(await screen.findByText('?tab=providers')).toBeTruthy();
  },
);


it('opens About for a registered but missing Codex, then reopens a populated picker after provisioning', async () => {
  host.codexBinaryReady = false;
  host.providers = [{ ...openai, models: { codex: [] } }];
  renderHome();
  await openPicker();
  expect(await screen.findByText('logic.confirm.codexBinaryMissingTitle')).toBeTruthy();
  fireEvent.click(screen.getByRole('link', { name: 'settings.tabs.about' }));
  expect(await screen.findByText('?tab=about')).toBeTruthy();

  // Simulate an external provisioning success and its resulting provider snapshot.
  host.codexBinaryReady = true;
  host.providers = [openai];
  fireEvent.click(screen.getByRole('link', { name: 'Back to draft' }));
  await openPicker();
  expect(await screen.findByRole('option', { name: /GPT-5.4/ })).toBeTruthy();
  expect(screen.queryByText('logic.confirm.codexBinaryMissingTitle')).toBeNull();
  expect(host.refreshModels).toHaveBeenNthCalledWith(2, 'model-selector-open');
});
