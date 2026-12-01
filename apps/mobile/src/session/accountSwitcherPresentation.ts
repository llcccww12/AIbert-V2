import type { MobileSavedAccount } from '@/auth/mobileAccountVault';
import { MOBILE_BRAND_NAME } from '@/config/branding';

export interface AccountSwitcherPresentation {
  imageUrl: string | null;
  isOrg: boolean;
  subtitle: string | null;
  title: string;
}

export function presentSavedAccount(
  account: MobileSavedAccount,
): AccountSwitcherPresentation {
  const isOrg = account.kind === 'org';
  return {
    isOrg,
    imageUrl: isOrg ? account.orgLogoUrl : account.avatarUrl,
    title: isOrg
      ? account.orgName || account.displayName
      : account.displayName || account.email || MOBILE_BRAND_NAME,
    subtitle: isOrg ? account.displayName : account.email,
  };
}
