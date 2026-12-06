import type { Catalog, Provider } from '@aibert/model-providers';
import { createIpcError } from '../shared/ipc-errors.js';
import { activeOwnerScopeKey, getActiveAppSession, isAppSessionBoundaryPending } from './appSessionState.js';

export interface AlbertWorkspace {
  owner: string;
  origin: string;
  accountId: string;
  providers: Provider[];
  apiKey: string | null;
}

let required = false;
export function requireAlbertWorkspaceSignIn(): void {
  required = true;
}
export function isAlbertWorkspaceRequired(): boolean {
  return required;
}

let workspace: AlbertWorkspace | null = null;
let revision = 0;

export function getAlbertWorkspaceRevision(): number {
  return revision;
}

export function setAlbertWorkspace(next: AlbertWorkspace | null): void {
  workspace = next;
  revision += 1;
}

export function clearAlbertWorkspace(owner: string): boolean {
  if (workspace?.owner !== owner) return false;
  setAlbertWorkspace(null);
  return true;
}

export function getAlbertWorkspace(): AlbertWorkspace | null {
  return workspace && !isAppSessionBoundaryPending() && getActiveAppSession().mode === 'local' &&
    workspace.owner === activeOwnerScopeKey() ? workspace : null;
}

export function getAlbertWorkspaceCatalog(): Catalog {
  return { version: 'enterprise', providers: getAlbertWorkspace()?.providers ?? [] };
}

export function readAlbertModelKey(providerId: string): string | null {
  const current = getAlbertWorkspace();
  return current?.providers.some(provider => provider.id === providerId) ? current.apiKey : null;
}

interface TaskModel {
  agentKind: string;
  model: string;
  providerId?: string | null;
  remoteHostId?: string | null;
  agentDeviceId?: string | null;
}

export function requireAlbertWorkspace(): AlbertWorkspace | undefined {
  if (!required) return;
  const current = getAlbertWorkspace();
  if (!current) throw createIpcError('PRECONDITION_FAILED', 'Sign in to your enterprise account.');
  return current;
}

export function requireAlbertTaskModel(options: TaskModel): string | undefined {
  const current = requireAlbertWorkspace();
  if (!current) return;
  if (!current.providers.length) {
    throw createIpcError('PRECONDITION_FAILED', 'Your enterprise account has no available models.');
  }
  const provider = options.agentKind === 'codex' && !options.remoteHostId && !options.agentDeviceId
    ? current.providers.find(candidate => (!options.providerId || candidate.id === options.providerId) &&
      candidate.models.codex?.some(model => model.id === options.model))
    : undefined;
  if (!provider) {
    throw createIpcError('PRECONDITION_FAILED', 'Choose a model available to your enterprise account.');
  }
  return provider.id;
}
