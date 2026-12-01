import { app } from 'electron';

import {
  ALBERT_FEEDBACK_CATEGORIES,
  ALBERT_FEEDBACK_MAX_CONTENT,
  ALBERT_FEEDBACK_MAX_IMAGES,
  ALBERT_FEEDBACK_MAX_IMAGE_BYTES,
  type AlbertFeedbackInput,
  type AlbertFeedbackResult,
} from '../shared/albertFeedback';
import { clearAlbertAuthorization, getAlbertAuthorization } from './albertLogin';
import { activeOwnerScopeKey, isAppSessionBoundaryPending, onAppSessionInvalidated } from './appSessionState';

function isFeedbackInput(raw: unknown): raw is AlbertFeedbackInput {
  if (!raw || typeof raw !== 'object') return false;
  const { category, content, idempotencyKey, rating, images } = raw as Partial<AlbertFeedbackInput>;
  if (!category || !ALBERT_FEEDBACK_CATEGORIES.includes(category) ||
      typeof content !== 'string' || content.length > ALBERT_FEEDBACK_MAX_CONTENT * 2 ||
      Array.from(content).length > ALBERT_FEEDBACK_MAX_CONTENT ||
      typeof idempotencyKey !== 'string' || !/^[\w-]{1,128}$/.test(idempotencyKey)) return false;
  if (rating !== undefined && (!Number.isInteger(rating) || rating < 1 || rating > 5)) return false;
  if (images !== undefined && (!Array.isArray(images) || images.length > ALBERT_FEEDBACK_MAX_IMAGES ||
      !images.every((image) => image instanceof Uint8Array && image.byteLength > 0 &&
        image.byteLength <= ALBERT_FEEDBACK_MAX_IMAGE_BYTES))) return false;
  return Boolean(content.trim() || images?.length);
}

export async function submitAlbertFeedback(raw: unknown): Promise<AlbertFeedbackResult> {
  if (!isFeedbackInput(raw)) return { ok: false, reason: 'invalid' };

  const scope = activeOwnerScopeKey();
  const abort = new AbortController();
  const stop = onAppSessionInvalidated(() => abort.abort());
  try {
    const auth = await getAlbertAuthorization();
    if (!auth || abort.signal.aborted || activeOwnerScopeKey() !== scope || isAppSessionBoundaryPending()) {
      return { ok: false, reason: 'sign-in' };
    }

    const body = new FormData();
    body.set('category', raw.category);
    body.set('content', raw.content);
    body.set('platform', 'desktop');
    body.set('client_version', app.getVersion());
    if (raw.rating !== undefined) body.set('rating', String(raw.rating));
    for (const [index, image] of (raw.images ?? []).entries()) {
      body.append('images', new Blob([new Uint8Array(image)]), `screenshot-${index + 1}`);
    }

    const response = await fetch(`${auth.origin}/api/v1/feedback`, {
      method: 'POST', body, redirect: 'error',
      headers: { Authorization: `Bearer ${auth.accessToken}`, 'Idempotency-Key': raw.idempotencyKey },
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(30_000)]),
    });
    if (response.ok) {
      const result = await response.json() as { id?: unknown } | null;
      if (abort.signal.aborted) return { ok: false, reason: 'sign-in' };
      return typeof result?.id === 'string' && result.id
        ? { ok: true, id: result.id }
        : { ok: false, reason: 'failed' };
    }

    await response.body?.cancel();
    if (abort.signal.aborted) return { ok: false, reason: 'sign-in' };
    if (response.status === 401) {
      clearAlbertAuthorization(auth.accessToken);
      return { ok: false, reason: 'sign-in' };
    }
    if (response.status === 429) return { ok: false, reason: 'rate-limited' };
    if (response.status === 400 || response.status === 413 || response.status === 422) {
      return { ok: false, reason: 'invalid' };
    }
    return { ok: false, reason: 'failed' };
  } catch {
    return { ok: false, reason: abort.signal.aborted ? 'sign-in' : 'failed' };
  } finally {
    stop();
  }
}
