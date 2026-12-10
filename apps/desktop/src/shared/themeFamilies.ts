import { BRAND_NAME } from '@aibert/maker-shared/branding';

export const DEFAULT_FAMILY_ID = 'github';

/** Family identity and display names shared by native and remote settings. */
export const BUILTIN_THEME_FAMILIES = [
  { id: 'cindy', name: BRAND_NAME }, { id: 'default', name: 'Classic' },
  { id: 'atom-one', name: 'Atom One' }, { id: 'solarized-light', name: 'Solarized Light' },
  { id: 'eclipse', name: 'Eclipse' }, { id: 'monokai-pro', name: 'Monokai Pro' },
  { id: 'github', name: 'GitHub' }, { id: 'material-ocean-hc', name: 'Material Ocean High Contrast' },
] as const;
