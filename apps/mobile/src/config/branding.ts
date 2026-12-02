import { ALBERT_BRAND_NAME } from '@aibert/maker-shared/branding';
import { AIBERT_BRAND_IDENTITY } from '@aibert/maker-shared/brand-identity';
import identities from '../../app-identity.json';

export const MOBILE_SOURCE_PREVIEW = process.env.EXPO_PUBLIC_ALBERT_BRAND === '1';
export const MOBILE_BRAND_NAME = ALBERT_BRAND_NAME;
export type MobileAppScheme = 'aibert' | 'aibertcn' | 'aibertdev';
export type MobileAppRegion = keyof typeof identities;

export function mobileAppScheme(region: MobileAppRegion): MobileAppScheme {
  return identities[MOBILE_SOURCE_PREVIEW ? 'global' : region].scheme as MobileAppScheme;
}

const configuredRegion = process.env.EXPO_PUBLIC_AIBERT_AUTH_REGION?.trim();
const primaryScheme = mobileAppScheme(
  configuredRegion === 'global' || configuredRegion === 'dev' ? configuredRegion : 'cn',
);

// Other editions and historical links are recognized on input. Expo only
// registers the active edition's new scheme as its route for generated links.
export const MOBILE_LINK_IDENTITY = {
  ...AIBERT_BRAND_IDENTITY,
  primaryScheme,
  legacySchemes: [...new Set([
    ...Object.values(identities).map(({ scheme }) => scheme),
    'cindy', 'cindycn', 'cindydev', 'xdt-maker',
  ])].filter(scheme => scheme !== primaryScheme),
};
