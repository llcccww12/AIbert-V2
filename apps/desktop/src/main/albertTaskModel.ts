import { createIpcError } from '../shared/ipc-errors.js';
import { projectAlbertModelProviders } from './albertModelCatalog.js';
import { allowsAlbertPersonalSubscriptions, refreshAlbertPersonalSubscriptionPolicy } from './albertSubscriptionPolicy.js';
import { isAlbertPersonalSubscriptionSource, isKnownAlbertPersonalSubscriptionId } from './albertPersonalSource.js';
import { getDesktopProviderService } from './maker-host/createDesktopProviderService.js';
import { requireAlbertWorkspace } from './albertWorkspace.js';

interface TaskModel {
  agentKind: string;
  model: string;
  providerId?: string | null;
  remoteHostId?: string | null;
  agentDeviceId?: string | null;
}

export async function requireAlbertTaskModel(options: TaskModel): Promise<string | undefined> {
  const workspace = requireAlbertWorkspace();
  if (!workspace) return;
  const { agentKind, model } = options;
  const localBuiltin = !options.remoteHostId && !options.agentDeviceId &&
    (agentKind === 'codex' || agentKind === 'claude-code' || agentKind === 'pi');
  const provider = workspace.apiKey && localBuiltin
    ? projectAlbertModelProviders(workspace.providers).find(candidate =>
        (!options.providerId || candidate.id === options.providerId) &&
        candidate.models[agentKind]?.some(entry => entry.id === model && !entry.disabled))
    : undefined;
  if (provider) return provider.id;

  // An absent source can resolve only within the authorized enterprise directory.
  // Personal subscriptions always require an explicitly bound source.
  if (localBuiltin && options.providerId &&
      !workspace.providers.some(candidate => candidate.id === options.providerId) &&
      isKnownAlbertPersonalSubscriptionId(options.providerId)) {
    if (!(await refreshAlbertPersonalSubscriptionPolicy())) {
      throw createIpcError('PRECONDITION_FAILED',
        'Your enterprise account does not currently allow personal subscriptions. Choose an available enterprise model.');
    }
    const available = await getDesktopProviderService({ allowSideEffects: false }).listProviders({
      allowSideEffects: false, snapshotOnly: true, includeMediaReadiness: false,
    });
    if (requireAlbertWorkspace() === workspace && allowsAlbertPersonalSubscriptions() &&
        available.some(candidate => candidate.id === options.providerId && candidate.connected &&
          !candidate.suspended && isAlbertPersonalSubscriptionSource(candidate) &&
          candidate.agents.includes(agentKind) &&
          candidate.models[agentKind]?.some(entry => entry.id === model && !entry.disabled))) {
      return options.providerId;
    }
  }

  if (!workspace.providers.length && !options.providerId) {
    throw createIpcError('PRECONDITION_FAILED', 'Your enterprise account has no available models.');
  }
  throw createIpcError('PRECONDITION_FAILED', 'Choose a model available to your enterprise account.');
}
