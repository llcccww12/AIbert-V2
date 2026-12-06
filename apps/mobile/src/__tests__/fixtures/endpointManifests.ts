const regionDomains = { cn: 'cindy.com.cn', global: 'cindy.app' } as const;

export function endpointManifest(region: keyof typeof regionDomains) {
  const domain = regionDomains[region];
  return {
    schemaVersion: 1,
    authApiBaseUrl: `https://auth.${domain}`,
    agentNetApiBaseUrl: `https://agent-net.${domain}`,
    cdnBaseUrl: `https://hotfix.${domain}/cindy`,
    chatApiBaseUrl: `https://chat-${region}.cindy.app`,
    shareBaseUrl: `https://share.${domain}`,
  };
}
