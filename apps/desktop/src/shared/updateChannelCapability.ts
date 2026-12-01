/**
 * Beta update-channel availability is a build capability, not a renderer-only
 * visibility choice. Keep every caller on the same platform/architecture rule.
 */
export function supportsBetaUpdateChannel(platform: string, arch: string): boolean {
  return platform !== 'linux' || arch === 'x64' || arch === 'arm64';
}

/** Placeholder builds are not an installed release and cannot apply app updates. */
export function isVersionlessAppVersion(version: string): boolean {
  return version === '0.0.0' || version.startsWith('0.0.0-');
}
