export type EnterpriseCatalogCategory = 'enterprise' | 'enterpriseInternational';

const internationalPluginIds = new Set([
  'cindy-antigravity-acp', 'agy-acp', 'aibert-github', 'aibert-gitlab', 'aibert-notion',
  'cindy-github', 'cindy-gitlab', 'cindy-notion',
  'cloudflare-dns', 'grok-acp', 'icloud-mail', 'kiro-acp', 'outlook-mail',
  'world-bank-open-data', 'x-manager', 'yahoo-mail',
  'google-calendar', 'google-drive', 'google-gmail', 'google-sheets',
]);

export function enterpriseCatalogCategory(ghostId: string): EnterpriseCatalogCategory {
  return internationalPluginIds.has(ghostId) ? 'enterpriseInternational' : 'enterprise';
}
