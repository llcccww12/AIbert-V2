import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildUserProvider, type ProviderView } from '@aibert/model-providers';
import { activeOwnerScopeKey, commitVolatileAppSession, getActiveAppSession } from '../appSessionState.js';
import { requireAlbertWorkspaceSignIn, setAlbertWorkspace } from '../albertWorkspace.js';
import { requireAlbertTaskModel } from '../albertTaskModel.js';

const controls = vi.hoisted(() => ({
  allow: false,
  hasApiKeys: false,
  providers: [] as ProviderView[],
}));

vi.mock('../albertSubscriptionPolicy.js', () => ({
  allowsAlbertPersonalSubscriptions: () => controls.allow,
  refreshAlbertPersonalSubscriptionPolicy: async () => controls.allow,
}));

vi.mock('../maker-host/createDesktopProviderService.js', () => ({
  getDesktopProviderService: () => ({ listProviders: async () => controls.providers }),
}));

vi.mock('../subscription-accounts/apiKeyMembers.js', () => ({
  apiKeyPoolMembers: () => controls.hasApiKeys ? [{}] : [],
}));

const baseUrl = 'https://enterprise.example/v1';
const providerId = 'aibert-enterprise-fixture';
const enterpriseModel = '6da95c8c-e7e2-45d9-ba97-2aafb1783f61';
const unsupportedModel = 'aee2508b-3b50-4567-9a45-26e0763d56c9';
const previous = getActiveAppSession();

function signIn(apiKey: string | null = 'synthetic-enterprise-key') {
  const provider = buildUserProvider({
    id: providerId, name: 'Enterprise fixture',
    runtimes: { codex: { baseUrl, models: [{
      id: enterpriseModel, name: 'Fixture', route: { baseUrl, wireProtocol: 'openai-chat' },
    }, {
      id: unsupportedModel, name: 'Unsupported fixture', route: { baseUrl, wireProtocol: 'anthropic-messages' },
    }] } },
  });
  setAlbertWorkspace({
    owner: activeOwnerScopeKey(), origin: 'https://enterprise.example', accountId: 'fixture',
    providers: [{ ...provider, source: 'organization' }], apiKey,
  });
}

beforeEach(() => {
  requireAlbertWorkspaceSignIn();
  commitVolatileAppSession('local');
  controls.allow = false;
  controls.hasApiKeys = false;
  controls.providers = [];
  signIn();
});

afterEach(() => {
  setAlbertWorkspace(null);
  commitVolatileAppSession(previous.mode, previous.dataOwnerId);
});

describe('enterprise task model admission', () => {
  // Unit: the Desktop task start, turn and switch boundary uses the roster
  // and live authorization together. The same UUID is available on each bridge.
  it.each(['codex', 'claude-code', 'pi'])('admits authorized %s and denies it after enterprise grant loss', async (agentKind) => {
    const route = { agentKind, model: enterpriseModel, providerId };
    expect(await requireAlbertTaskModel(route)).toBe(providerId);
    await expect(requireAlbertTaskModel({ ...route, model: unsupportedModel })).rejects.toThrow('Choose a model available');
    signIn(null);
    await expect(requireAlbertTaskModel(route)).rejects.toThrow('Choose a model available');
  });

  // Unit: a personal model cannot be chosen implicitly or resumed on a denied
  // binding. The same task can still select a team model after revocation.
  it('requires a connected explicit subscription and allows selecting a team source after revocation', async () => {
    const subscription = {
      ...buildUserProvider({ id: 'openai', name: 'Fixture subscription', runtimes: { codex: {
        baseUrl: 'https://chatgpt.com/backend-api/codex', models: [{ id: 'gpt-fixture', name: 'Fixture' }],
      } } }),
      source: 'builtin' as const, auth: { method: 'oauth' as const, native: 'codex' as const }, connected: true,
    };
    controls.providers = [subscription];
    const route = { agentKind: 'codex', model: 'gpt-fixture', providerId: 'openai' };
    await expect(requireAlbertTaskModel(route)).rejects.toThrow('does not currently allow personal subscriptions');
    controls.allow = true;
    expect(await requireAlbertTaskModel(route)).toBe('openai');
    await expect(requireAlbertTaskModel({ ...route, providerId: null })).rejects.toThrow('Choose a model available');
    await expect(requireAlbertTaskModel({ ...route, remoteHostId: 'ssh-fixture' })).rejects.toThrow('Choose a model available');
    await expect(requireAlbertTaskModel({ ...route, agentKind: 'acp' })).rejects.toThrow('Choose a model available');
    controls.hasApiKeys = true;
    await expect(requireAlbertTaskModel(route)).rejects.toThrow('Choose a model available');
    controls.hasApiKeys = false;
    controls.providers = [{ ...subscription, connected: false }];
    await expect(requireAlbertTaskModel(route)).rejects.toThrow('Choose a model available');
    controls.providers = [subscription];
    controls.allow = false;
    await expect(requireAlbertTaskModel(route)).rejects.toThrow('does not currently allow personal subscriptions');
    expect(await requireAlbertTaskModel({ ...route, model: enterpriseModel, providerId })).toBe(providerId);
    setAlbertWorkspace(null);
    controls.allow = true;
    await expect(requireAlbertTaskModel(route)).rejects.toThrow('Sign in to your enterprise account');
  });
});
