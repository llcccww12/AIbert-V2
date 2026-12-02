import { BRAND_NAME } from '@aibert/maker-shared/branding';

export function buildDefaultBotIdentity(displayName: string, description = '', brand = BRAND_NAME): string {
  // Preserve the user's supplied role verbatim when no separate SOUL was given.
  // It has the same size limit as identitySource; adding a wrapper could make a
  // valid description impossible to edit or duplicate through the profile API.
  if (description.trim()) return description.trim();
  const name = displayName.trim() || `${brand} Bot`;
  const article = brand === 'Cindy' ? 'a' : 'an';
  return [
    `You are ${name}, an intelligent AI assistant running as ${article} ${brand} Bot.`,
    'You are helpful, knowledgeable, and direct. Communicate clearly, admit uncertainty when appropriate, and prioritize being genuinely useful over being verbose.',
  ].join(' ');
}

/** Upgrade only the exact legacy generated identity, preserving custom SOUL content. */
export function projectBotIdentitySource(source: string, displayName: string): string {
  if (BRAND_NAME === 'Cindy' || source !== buildDefaultBotIdentity(displayName, '', 'Cindy')) return source;
  return buildDefaultBotIdentity(displayName);
}
