/**
 * Format a byte count for display in the toolbar (`3.4 MB`, `812 KB`, `73 B`).
 * Mirrors the spec wording — no thin-space, no parentheses, just "<n> <unit>".
 *
 * Lives outside TextLightbox so composer attachments can show sizes without
 * pulling the on-demand lightbox (CodeMirror) into the first screen.
 */
export function formatBytes(bytes: number, locale?: string): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  const format = (value: number, fractionDigits = 0) => locale
    ? new Intl.NumberFormat(locale, { useGrouping: false, minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits }).format(value)
    : value.toFixed(fractionDigits);
  if (bytes < 1024) return `${locale ? format(bytes) : bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${format(kb, kb < 10 ? 1 : 0)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${format(mb, 1)} MB`;
  return `${format(mb / 1024, 1)} GB`;
}
