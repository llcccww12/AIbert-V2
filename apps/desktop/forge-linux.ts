import fs from 'node:fs';
import path from 'node:path';
import { UPSTREAM_BRAND_IDENTITY, brandExecutableName, type BrandIdentity, type AppRegion } from '@aibert/maker-shared/brand-identity';

/** Release identity outside ASAR for the unprivileged Linux installer. */
export function stageLinuxBuildInfo(
  buildPath: string, platform: string, arch: string, version: string, region: AppRegion,
  identity: BrandIdentity = UPSTREAM_BRAND_IDENTITY,
): void {
  if (platform !== 'linux') return;
  if (!['x64', 'arm64'].includes(arch) || !['global', 'cn', 'dev'].includes(region)
    || !/^[0-9]+\.[0-9]+\.[0-9]+([+-][A-Za-z0-9.-]+)?$/.test(version)) {
    throw new Error('Invalid Linux build identity');
  }
  fs.writeFileSync(path.join(buildPath, 'resources', 'linux-build-info'),
    `${identity.cdnPrefix}-linux-v1\n${version}\n${arch}\n${region}\n${brandExecutableName(region, identity)}\n`);
}
