import type { AgentNetClient } from '@aibert/agent-net-relay/client';
import type { AlbertRelayRoute } from '../../shared/albertAccountRelay.js';

type Connector = (official: AgentNetClient, route: AlbertRelayRoute, assertCurrent: () => void) => Promise<AgentNetClient>;
let read: () => AlbertRelayRoute | null = () => null;
let connect: Connector;

export function installAlbertAccountRelayRouting(readSelection: typeof read, open: Connector) {
  read = readSelection;
  connect = open;
}

export const selectedAlbertAccountRelay = () => read();
export const connectAlbertAccountRelay: Connector = (...args) => connect(...args);
