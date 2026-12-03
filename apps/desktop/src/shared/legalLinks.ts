/** Links supplied by the private deployment at build time. */
export interface LegalLinks {
  termsOfService: string;
  privacyPolicy: string;
  giftCardTerms: string;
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
  termsOfService: legalUrl(import.meta.env.VITE_AIBERT_TERMS_OF_SERVICE_URL),
  privacyPolicy: legalUrl(import.meta.env.VITE_AIBERT_PRIVACY_POLICY_URL),
  giftCardTerms: legalUrl(import.meta.env.VITE_AIBERT_GIFT_CARD_TERMS_URL),
};
