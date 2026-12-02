export const ALBERT_ACCOUNT_RELAY_CHANNEL = 'albert-relay:command';

export type AlbertRelayRoute = {
  kind: 'host' | 'server' | 'joined';
  url: string;
  name: string;
};

export interface AlbertRelayState {
  authority: string;
  selected: string | null;
  routes: AlbertRelayRoute[];
  localAddress: string | null;
  error?: string;
}

export type AlbertRelayCommand =
  | { type: 'state' }
  | { type: 'host' }
  | { type: 'use'; url: string | null }
  | { type: 'join'; url: string }
  | { type: 'deploy'; sshHostId: string; url: string };
