import { ALBERT_DESKTOP_BRAND, BRAND_NAME } from '@aibert/maker-shared/branding';

/**
 * Provider-documented attribution, scoped to the actual destination (not a model
 * name or preset). Explicit connection headers, including empty values and the
 * legacy X-Title alias, take precedence over host and SDK defaults.
 * https://openrouter.ai/docs/app-attribution
 * https://vercel.com/docs/ai-gateway/ecosystem/app-attribution
 * https://docs.requesty.ai/quickstart
 */
export function withProviderAppAttribution(
  upstream: string,
  headers: Readonly<Record<string, string>> = {},
  sdkHeaders: Readonly<Record<string, string>> = {},
  headerDelete: readonly string[] = [],
): Record<string, string> {
  const result = { ...sdkHeaders, ...headers };
  let origin: string;
  try { origin = new URL(upstream).origin; } catch { return result; }
  const openRouter = origin === 'https://openrouter.ai';
  if (!openRouter && origin !== 'https://ai-gateway.vercel.sh' &&
      origin !== 'https://router.requesty.ai' && origin !== 'https://router.eu.requesty.ai') {
    return result;
  }
  const explicit = new Set(Object.keys(headers).map(name => name.toLowerCase()));
  const deleted = new Set(headerDelete.map(name => name.toLowerCase()));
  const setDefault = (name: string, value: string | undefined, aliases: string[] = []) => {
    const names = new Set([name.toLowerCase(), ...aliases]);
    // SDK identity is not the user's explicit attribution. Remove its aliases
    // too so an inherited harness title cannot compete with the host on the wire.
    for (const key of Object.keys(result)) {
      if (names.has(key.toLowerCase()) && !Object.hasOwn(headers, key)) delete result[key];
    }
    if (value !== undefined && ![...names].some(key => explicit.has(key) || deleted.has(key))) result[name] = value;
  };
  setDefault('HTTP-Referer', ALBERT_DESKTOP_BRAND ? undefined : 'https://cindy.app');
  setDefault(openRouter ? 'X-OpenRouter-Title' : 'X-Title', BRAND_NAME,
    openRouter ? ['x-title'] : []);
  return result;
}
