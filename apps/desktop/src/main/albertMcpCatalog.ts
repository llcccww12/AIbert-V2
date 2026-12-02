import { brandProductCopy } from '@aibert/maker-shared/branding';
import type { AlbertMcpConnector } from '../shared/customMcp.js';
import { getAlbertApiSession } from './albertApiClient.js';

interface Gateway {
  url?: string;
  transport?: string;
}

interface Connector {
  id: string;
  name: string;
  mcp_gateway?: Gateway;
  credentials?: Array<{ id: string; name: string; mcp_gateway?: Gateway }>;
}

export async function listAlbertMcpConnectors(): Promise<AlbertMcpConnector[]> {
  const session = await getAlbertApiSession();
  const route = '/api/v1/connectors';
  const size = 50;
  const entries: AlbertMcpConnector[] = [];
  for (let page = 1; ; page++) {
    const reply = await session.json<{ connectors: Connector[]; total_count: number }>(
      `${route}?page=${page}&page_size=${size}`, { redactErrorDetails: true, logLabel: route },
    );
    for (const connector of reply.connectors) {
      const name = brandProductCopy(connector.name);
      if (connector.credentials?.length) {
        for (const credential of connector.credentials) {
          entries.push({
            id: `${connector.id}/${credential.id}`,
            name: `${name} · ${credential.name}`,
            url: validGateway(credential.mcp_gateway, session.origin),
          });
        }
      } else {
        entries.push({ id: connector.id, name, url: validGateway(connector.mcp_gateway, session.origin) });
      }
    }
    if (!reply.connectors.length || page * size >= reply.total_count) return entries;
  }
}

function validGateway(gateway: Gateway | undefined, origin: string): string | undefined {
  if (gateway?.transport !== 'streamable_http' || typeof gateway.url !== 'string') return undefined;
  try {
    const url = new URL(gateway.url);
    if (url.origin === origin && url.pathname.startsWith('/mcp/') &&
        !url.username && !url.password && !url.search && !url.hash) return url.href;
  } catch {
    // A connector with an invalid gateway stays visible without the add action.
  }
  return undefined;
}
