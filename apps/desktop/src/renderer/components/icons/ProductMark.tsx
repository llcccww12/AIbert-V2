import {
  CINDY_MARK_TRANSFORM,
  CINDY_MARK_PATH,
  CINDY_MARK_EARRING_PATH,
  CINDY_MARK_EARRING_COLOR,
} from '@aibert/model-providers/branding';
import { ALBERT_DESKTOP_BRAND } from '@aibert/maker-shared/branding';
import { albertIcon } from '@/hooks/useBrandLogo';

/** Compact icon in workspace and provider chrome. */
export function ProductMark({ size = 14, className }: { size?: number; className?: string }) {
  if (ALBERT_DESKTOP_BRAND) {
    return <img src={albertIcon} width={size} height={size} className={className} alt="" />;
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className={className} aria-hidden>
      <g transform={CINDY_MARK_TRANSFORM}>
        <path d={CINDY_MARK_PATH} fill="currentColor" />
        <path d={CINDY_MARK_EARRING_PATH} fill={CINDY_MARK_EARRING_COLOR} />
      </g>
    </svg>
  );
}
