import { MOBILE_BRAND_NAME } from '@/config/branding';

export function buildMobileDeviceName(input: {
  constantsDeviceName?: string | null;
  platform: string;
}): string {
  const trimmed = input.constantsDeviceName?.trim();
  return trimmed || `${MOBILE_BRAND_NAME} ${input.platform}`;
}
