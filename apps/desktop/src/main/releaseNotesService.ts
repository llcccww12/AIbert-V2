/**
 * releaseNotesService.ts
 * ---------------------------------------------------------------------------
 * Fetches per-version release notes from the CDN, plus a version-index so the
 * renderer can show every unread notice at once after a cross-version upgrade.
 *
 * URL shapes:
 *   per-version:   {CDN_BASE}/notice/{platformKey}/{version}.json
 *   version index: {CDN_BASE}/notice/{platformKey}/index.json
 *     e.g. https://cdn.example.com/app/notice/darwin-arm64/index.json
 *          → ["0.0.31", "0.0.78", ..., "0.0.124"]  (sorted ascending)
 *
 * The platform key is the SAME `${process.platform}-${process.arch}` value
 * used by manifestService — release notes and hot-update manifests share the
 * platform-axis convention so they can live next to each other on the CDN.
 *
 * The renderer should never hit the CDN directly — base URL stays in main and
 * CORS is bypassed by routing through net.request.
 *
 * Returns null on failure. AIbert source builds treat an unpublished index
 * as an empty list.
 *
 * Successful fetches are cached in-memory (platform is constant for the life
 * of the process) to avoid hammering CDN when the user re-opens the dialog
 * from the sidebar.
 */

import { StringDecoder } from 'node:string_decoder';

import { AIBERT_BRAND_IDENTITY, BRAND_IDENTITY } from '@aibert/maker-shared/brand-identity';
import { app, net } from 'electron';

import {
  hasRenderableContent,
  type RawReleaseNotes,
} from '../shared/releaseNotesContent';
import { isVersionlessAppVersion } from '../shared/updateChannelCapability';

import { getAppUpdateBaseUrl, getPlatformKey } from './manifestService';
import { compareAppUpdateVersions } from './updateVersionPolicy';

import { createLogger } from './logger';

const log = createLogger('releaseNotesService');

// ── Types ──────────────────────────────────────────────────────────────────

// ── Constants ──────────────────────────────────────────────────────────────

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_RETRIES = 3;
const RETRY_BASE_DELAY_MS = 1_000;

// ── State ──────────────────────────────────────────────────────────────────

const cache = new Map<string, RawReleaseNotes>();
const inFlight = new Map<string, Promise<RawReleaseNotes | null>>();

// Sorted ascending list of every version that has a notice JSON on the CDN
// for this platform. Empty indexes stay uncached so the first publication
// becomes visible without restarting.
let indexCache: { base: string; versions: string[] } | null = null;

// ── Core ───────────────────────────────────────────────────────────────────

/**
 * Result of a single CDN fetch attempt.
 * - `ok` + `data`: HTTP 200 + valid JSON.
 * - `ok: false`: failure, with a status code when the server rejected the request.
 * - `retryable` error: network error / timeout — caller can retry.
 */
type FetchAttempt<T> =
  | { ok: true; data: T }
  | { ok: false; retryable: boolean; statusCode?: number };

/**
 * Single attempt at fetching a JSON document from the CDN.
 * Resolves with structured result so the retry wrapper can decide whether to
 * back off and retry or give up immediately.
 */
function fetchCdnJsonOnce<T>(url: string, limits?: { timeoutMs: number; maxBytes: number }): Promise<FetchAttempt<T>> {
  return new Promise((resolve) => {
    try {
      const request = limits ? net.request({ url, redirect: 'error', credentials: 'omit' }) : net.request(url);
      const decoder = new StringDecoder('utf8');
      let body = '';
      let bodyBytes = 0;
      let settled = false;
      let aborted = false;

      const finish = (value: FetchAttempt<T>, abortRequest = false): void => {
        if (!settled) {
          settled = true;
          if (timeout) clearTimeout(timeout);
          resolve(value);
        }
        // Resource cleanup is independent of settling the business result.
        if (abortRequest && !aborted) {
          aborted = true;
          request.abort();
        }
      };
      const timeout = setTimeout(() => {
        log.info('Timeout: %s', url);
        finish({ ok: false, retryable: true }, true);
      }, limits?.timeoutMs ?? REQUEST_TIMEOUT_MS);

      request.on('response', (response) => {
        response.on('error', (err) => {
          log.error('Response error for %s:', url, err);
          finish({ ok: false, retryable: true }, true);
        });
        response.on('aborted', () => finish({ ok: false, retryable: true }, true));
        if (settled) {
          finish({ ok: false, retryable: true }, true);
          return;
        }
        if (response.statusCode !== 200) {
          log.info('HTTP %d for %s', response.statusCode, url);
          // No error body is needed; don't leave an unread native loader alive.
          finish({ ok: false, retryable: false, statusCode: response.statusCode }, true);
          return;
        }

        response.on('data', (chunk) => {
          if (settled) return;
          bodyBytes += Buffer.byteLength(chunk);
          if (bodyBytes > (limits?.maxBytes ?? MAX_RESPONSE_BYTES)) {
            body = '';
            finish({ ok: false, retryable: false }, true);
            return;
          }
          body += decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        response.on('end', () => {
          if (settled) return;
          try {
            body += decoder.end();
            finish({ ok: true, data: JSON.parse(body) as T });
          } catch (err) {
            log.error('JSON parse failed for %s:', url, err);
            finish({ ok: false, retryable: false });
          }
        });
      });

      request.on('error', (err) => {
        log.error('Request error for %s:', url, err);
        finish({ ok: false, retryable: true }, true);
      });

      try {
        request.end();
      } catch (err) {
        log.error('Request start failed for %s:', url, err);
        finish({ ok: false, retryable: true }, true);
      }
    } catch (err) {
      log.error('Unexpected error for %s:', url, err);
      resolve({ ok: false, retryable: true });
    }
  });
}

/**
 * Fetch a JSON document from the CDN with retries for transient failures.
 *
 * Retryable (network error / timeout): up to MAX_RETRIES attempts with
 * exponential backoff (1s → 2s → 4s). Non-retryable (HTTP non-200, JSON parse
 * error): returns null immediately — no point re-fetching a definitive answer.
 *
 * Returns the parsed value on 200, the optional fallback on 404, or null on failure.
 */
async function fetchCdnJson<T>(url: string, notFoundValue?: T): Promise<T | null> {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    if (attempt > 0) {
      const delayMs = RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
      log.info('Retry %d/%d for %s in %dms', attempt, MAX_RETRIES, url, delayMs);
      await new Promise((r) => setTimeout(r, delayMs));
    }

    const result = await fetchCdnJsonOnce<T>(url);
    if (result.ok) return result.data;
    if (!result.retryable) return result.statusCode === 404 ? notFoundValue ?? null : null;
  }

  log.info('All retries exhausted for %s', url);
  return null;
}

/**
 * Fetch release notes JSON for a given version from CDN.
 * Platform is resolved internally via `getPlatformKey()` (same axis as the
 * hot-update manifest), so callers never need to pass it.
 * Returns null on 404 / network error / parse error (silent — caller decides UX).
 */
export async function fetchReleaseNotes(version: string): Promise<RawReleaseNotes | null> {
  const base = getAppUpdateBaseUrl();
  if (!base) return null;
  const key = `${base}/${version}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const pending = inFlight.get(key);
  if (pending) return pending;

  const request = (async () => {
    const platform = getPlatformKey();
    // Cache-bust to dodge stale CDN edges
    const url = `${base}/notice/${platform}/${version}.json?t=${Date.now()}`;
    const json = await fetchCdnJson<RawReleaseNotes>(url);
    if (!json || getAppUpdateBaseUrl() !== base) return null;
    // A 200 payload with nothing renderable (e.g. a v2 document whose topics
    // are all malformed) is treated as a failed fetch and NOT cached — the
    // process-lifetime cache would otherwise keep serving the bad document
    // even after the CDN is corrected, and the renderer would reject it anyway.
    if (!hasRenderableContent(json)) {
      log.warn('Payload has no renderable content, treating as failure: version=%s', version);
      return null;
    }
    cache.set(key, json);
    log.info('Fetched OK: version=%s, sections=%d', json.version, json.sections?.length ?? 0);
    return json;
  })();
  inFlight.set(key, request);

  try {
    return await request;
  } finally {
    if (inFlight.get(key) === request) inFlight.delete(key);
  }
}

/**
 * Fetch the sorted list of every version that has a notice JSON on the CDN
 * for this platform. Used by the renderer to compute the range of unread
 * versions when a user upgrades across several releases and needs to see all
 * intermediate release notes at once.
 *
 * Payload: `["0.0.31", "0.0.78", ..., "0.0.124"]` — sorted ascending, no
 * duplicates. Anything unexpected (non-array / non-string entries) is
 * defensively filtered to keep bad CDN edges from crashing renderer code.
 *
 * AIbert source builds receive [] for an unpublished index. Failures return
 * null. Only non-empty results are cached for the process lifetime.
 */
export async function fetchReleaseNotesIndex(): Promise<string[] | null> {
  const base = getAppUpdateBaseUrl();
  if (!base) return null;
  if (indexCache?.base === base) return indexCache.versions;
  const platform = getPlatformKey();
  const url = `${base}/notice/${platform}/index.json?t=${Date.now()}`;
  const versionless = BRAND_IDENTITY === AIBERT_BRAND_IDENTITY
    && isVersionlessAppVersion(app.getVersion());
  const json = await fetchCdnJson<unknown>(url, versionless ? [] : undefined);
  if (getAppUpdateBaseUrl() !== base) return null;
  if (!Array.isArray(json)) {
    if (json !== null) log.warn('index.json is not an array; ignoring');
    return null;
  }
  const versions = json.filter((v): v is string => typeof v === 'string');
  if (versions.length > 0) {
    indexCache = { base, versions };
  } else if (json.length > 0) {
    log.warn('index.json contains no version strings; ignoring');
    return null;
  }
  log.info('Fetched index OK: %d versions', versions.length);
  return versions;
}

const ANNOUNCEMENT_CACHE_MS = 15 * 60 * 1_000;
type AnnouncementVersion = string | null | undefined;
let announcementRequest: { base: string; expiresAt: number; value: Promise<AnnouncementVersion> } | undefined;

export async function fetchDesktopUpdateAnnouncement(): Promise<AnnouncementVersion> {
  if (BRAND_IDENTITY !== AIBERT_BRAND_IDENTITY) return null;
  const current = app.getVersion();
  if (isVersionlessAppVersion(current)) return null;
  const base = getAppUpdateBaseUrl();
  if (!base) return null;

  if (announcementRequest?.base !== base || Date.now() >= announcementRequest.expiresAt) {
    const url = new URL(`${base}/announcement.json`);
    url.searchParams.set('platform', getPlatformKey());
    const value = fetchCdnJsonOnce<{ version?: unknown }>(url.href, { timeoutMs: 5_000, maxBytes: 1_024 })
      .then((result) => {
        if (!result.ok) return result.statusCode === 404 ? null : undefined;
        const version = result.data?.version;
        return typeof version === 'string' && /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/.test(version)
          && compareAppUpdateVersions(version, current) === 'newer' ? version : null;
      });
    announcementRequest = { base, expiresAt: Date.now() + ANNOUNCEMENT_CACHE_MS, value };
  }

  const version = await announcementRequest.value;
  return getAppUpdateBaseUrl() === base ? version : null;
}
