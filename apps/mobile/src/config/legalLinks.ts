/** Links supplied by the private deployment at build time. */
export interface LegalLinks {
  termsOfService: string;
  privacyPolicy: string;
}

function legalUrl(value: string | undefined): string {
  const configured = value?.trim() ?? '';
  if (!configured) return '';
  try {
    const { protocol, hostname } = new URL(configured);
    return hostname && (protocol === 'https:' || protocol === 'http:') ? configured : '';
  } catch {
    return '';
  }
}

export const LEGAL_LINKS: LegalLinks = {
  termsOfService: legalUrl(process.env.EXPO_PUBLIC_AIBERT_TERMS_OF_SERVICE_URL),
  privacyPolicy: legalUrl(process.env.EXPO_PUBLIC_AIBERT_PRIVACY_POLICY_URL),
};
