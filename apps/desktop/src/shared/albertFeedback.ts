export const ALBERT_FEEDBACK_CATEGORIES = ['bug', 'feature', 'experience', 'other'] as const;
export const ALBERT_FEEDBACK_MAX_CONTENT = 5000;
export const ALBERT_FEEDBACK_MAX_IMAGES = 3;
export const ALBERT_FEEDBACK_MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export interface AlbertFeedbackInput {
  category: (typeof ALBERT_FEEDBACK_CATEGORIES)[number];
  content: string;
  idempotencyKey: string;
  rating?: number;
  images?: Uint8Array[];
}

export type AlbertFeedbackAvailability = 'ready' | 'sign-in';

export type AlbertFeedbackResult =
  | { ok: true; id: string }
  | { ok: false; reason: 'sign-in' | 'rate-limited' | 'invalid' | 'failed' };
