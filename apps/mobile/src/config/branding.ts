import { ALBERT_BRAND_NAME, BRAND_NAME } from '@cindy/maker-shared/branding';
import { AIBERT_BRAND_IDENTITY, BRAND_IDENTITY } from '@cindy/maker-shared/brand-identity';

export const MOBILE_ALBERT_BRAND = process.env.EXPO_PUBLIC_ALBERT_BRAND === '1';
export const MOBILE_BRAND_NAME = MOBILE_ALBERT_BRAND ? ALBERT_BRAND_NAME : BRAND_NAME;
export const MOBILE_LINK_IDENTITY = MOBILE_ALBERT_BRAND ? AIBERT_BRAND_IDENTITY : BRAND_IDENTITY;
