import { afterEach, describe, expect, it, vi } from 'vitest';

import { submitAlbertFeedback } from '../albertFeedback';

const { authorize, clearAuthorization, onInvalidated } = vi.hoisted(() => ({
  authorize: vi.fn(), clearAuthorization: vi.fn(), onInvalidated: vi.fn(() => () => undefined),
}));

vi.mock('electron', () => ({ app: { getVersion: () => '0.1.0' } }));
vi.mock('../albertLogin', () => ({
  getAlbertAuthorization: authorize, clearAlbertAuthorization: clearAuthorization,
}));
vi.mock('../appSessionState', () => ({
  activeOwnerScopeKey: () => 'current-owner',
  isAppSessionBoundaryPending: () => false,
  onAppSessionInvalidated: onInvalidated,
}));

const feedback = { category: 'bug', content: 'A synthetic example', idempotencyKey: 'local-test-retry' };

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

// Unit coverage at the production submission boundary. No I/O or credentials
// are needed to reproduce the missing validation and backend wiring.
describe('AIbert feedback submission', () => {
  it('sends only the submitted fields to the signed-in server as multipart', async () => {
    authorize.mockResolvedValue({ origin: 'https://feedback.example.test:8443', accessToken: 'fake-access' });
    const send = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ id: 'receipt' }), { status: 201 }));
    vi.stubGlobal('fetch', send);

    const image = new Uint8Array([1, 2, 3]);
    await expect(submitAlbertFeedback({ ...feedback, rating: 4, images: [image] }))
      .resolves.toEqual({ ok: true, id: 'receipt' });

    const [url, request] = send.mock.calls[0]!;
    expect(send).toHaveBeenCalledTimes(1);
    expect(url).toBe('https://feedback.example.test:8443/api/v1/feedback');
    expect(request).toMatchObject({
      method: 'POST', redirect: 'error',
      headers: { Authorization: 'Bearer fake-access', 'Idempotency-Key': feedback.idempotencyKey },
    });
    const body = request?.body as FormData;
    expect([...body.keys()]).toEqual(['category', 'content', 'platform', 'client_version', 'rating', 'images']);
    expect(body.get('content')).toBe(feedback.content);
    expect(body.get('platform')).toBe('desktop');
    expect(body.get('rating')).toBe('4');
    expect(new Uint8Array(await (body.get('images') as Blob).arrayBuffer())).toEqual(image);
  });

  it('rejects malformed attachments before accessing credentials or the network', async () => {
    const send = vi.fn();
    vi.stubGlobal('fetch', send);
    await expect(submitAlbertFeedback({ ...feedback, images: ['/var/fixture.png'] }))
      .resolves.toEqual({ ok: false, reason: 'invalid' });
    expect(authorize).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('requires an account and reports an expired grant without a public fallback', async () => {
    const send = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal('fetch', send);
    authorize.mockResolvedValueOnce(null).mockResolvedValueOnce({
      origin: 'https://feedback.example.test', accessToken: 'fake-expired',
    });

    await expect(submitAlbertFeedback(feedback)).resolves.toEqual({ ok: false, reason: 'sign-in' });
    expect(send).not.toHaveBeenCalled();
    await expect(submitAlbertFeedback(feedback)).resolves.toEqual({ ok: false, reason: 'sign-in' });
    expect(send).toHaveBeenCalledOnce();
    expect(clearAuthorization).toHaveBeenCalledWith('fake-expired');
  });
});
