import { getAlbertWorkspace, type AlbertWorkspace } from './albertWorkspace.js';

interface PolicySnapshot {
  workspace: AlbertWorkspace;
  allowed: boolean;
  expiresAt: number;
}

let snapshot: PolicySnapshot | undefined;

export function readAlbertPersonalSubscriptionPolicy(workspace: AlbertWorkspace | null): boolean | undefined {
  return workspace && snapshot?.workspace === workspace && snapshot.expiresAt > Date.now()
    ? snapshot.allowed : undefined;
}

export function allowsAlbertPersonalSubscriptions(): boolean {
  return readAlbertPersonalSubscriptionPolicy(getAlbertWorkspace()) === true;
}

export function publishAlbertPersonalSubscriptionPolicy(value: PolicySnapshot): void {
  snapshot = value;
}
