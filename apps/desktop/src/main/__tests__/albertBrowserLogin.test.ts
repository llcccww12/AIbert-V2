import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: {}, shell: {} }));
vi.mock('../authManager', () => ({ albertOAuthSecret: {} }));
vi.mock('../appSessionState', () => ({}));

import { authorizeInBrowser } from '../albertLogin';

const servers: ReturnType<typeof createServer>[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
});

function submitAddress(entry: string, server: string, origin = new URL(entry).origin) {
  return fetch(entry, {
    method: 'POST',
    redirect: 'manual',
    headers: { Origin: origin },
    body: new URLSearchParams({ server }),
  });
}

it('opens a blank local form and exchanges only the matching deployment callback', async () => {
  let tenant: string;
  let tokenRequests = 0;
  let codeVerifier = '';
  const fixture = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/.well-known/oauth-authorization-server') {
      response.end(JSON.stringify({
        issuer: tenant,
        authorization_endpoint: tenant + '/oauth/authorize',
        token_endpoint: tenant + '/oauth/token',
      }));
      return;
    }
    if (request.url === '/oauth/token' && request.method === 'POST') {
      ++tokenRequests;
      let body = '';
      for await (const chunk of request) body += chunk;
      codeVerifier = new URLSearchParams(body).get('code_verifier') ?? '';
      response.end(JSON.stringify({ access_token: 'test-access', refresh_token: 'test-refresh', expires_in: 60 }));
      return;
    }
    response.writeHead(404).end();
  });
  servers.push(fixture);
  await new Promise<void>((resolve, reject) => fixture.once('error', reject).listen(0, '127.0.0.1', resolve));
  tenant = `http://127.0.0.1:${(fixture.address() as AddressInfo).port}`;

  const result = await authorizeInBrowser(null, async (entry) => {
    expect(entry).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/connect\/[\w-]+$/);
    const form = await fetch(entry);
    expect(form.headers.get('referrer-policy')).toBe('same-origin');
    expect(await form.text()).toContain('name="server" type="url" required maxlength="2048" value=""');
    expect((await submitAddress(entry, tenant, 'https://untrusted.example')).status).toBe(400);
    expect((await submitAddress(entry, 'https://cindy.app')).status).toBe(400);

    const redirect = await submitAddress(entry, tenant);
    expect(redirect.status).toBe(303);
    const authorize = new URL(redirect.headers.get('location')!);
    expect(authorize.origin).toBe(tenant);
    expect(authorize.pathname).toBe('/oauth/authorize');
    const callback = new URL(authorize.searchParams.get('redirect_uri')!);
    callback.searchParams.set('code', 'test-code');
    callback.searchParams.set('state', 'x'.repeat(43));
    expect((await fetch(callback)).status).toBe(400);
    expect(tokenRequests).toBe(0);

    callback.searchParams.set('state', authorize.searchParams.get('state')!);
    expect((await fetch(callback)).status).toBe(200);
    expect(tokenRequests).toBe(1);
    expect(createHash('sha256').update(codeVerifier).digest('base64url'))
      .toBe(authorize.searchParams.get('code_challenge'));
  });
  expect(result.origin).toBe(tenant);
  expect(result.tokens.access_token).toBe('test-access');
});

it('keeps an already bound deployment fixed', async () => {
  const bound = 'https://bound.example';
  await expect(authorizeInBrowser(bound, async (entry) => {
    const page = await fetch(entry);
    expect(await page.text()).toContain(`value="${bound}"`);
    expect((await submitAddress(entry, 'https://another.example')).status).toBe(400);
    throw new Error('Test stopped browser authorization');
  })).rejects.toThrow('Test stopped browser authorization');
});
