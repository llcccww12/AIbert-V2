/** Compatibility implementation is owned by the shared package; preserve this import contract. */
export {
  looksLikeXaiResponsesModel,
  xaiBareModelId,
  supportsXaiReasoningModel,
  sanitizeXaiModelInputBody,
  sanitizeXaiModelInputFromBody,
  createXaiModelInputSanitizeTransform,
  createXaiModelInputRecoveryRule
} from '@aibert/model-compat';
export type {
  SanitizeXaiModelInputOptions,
  XaiModelInputCompatOptions
} from '@aibert/model-compat';
