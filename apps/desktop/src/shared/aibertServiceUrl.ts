const legacyServiceDomains = ['cindy.app', 'cindy.cn', 'cindy.com.cn', 'cindy.ai', 'tapdb.com', 'tapapis.com'];

/** Known upstream service destinations which the private AIbert client does not use. */
export function isCindyServiceUrl(url: URL): boolean {
  const host = url.hostname.replace(/\.$/, '').toLowerCase();
  if (legacyServiceDomains.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
    return true;
  }
  if (host === 'github.com' || host === 'api.github.com' || host === 'raw.githubusercontent.com') {
    return /^\/(?:repos\/)?makecindy(?:\/|$)/i.test(url.pathname);
  }
  return false;
}
