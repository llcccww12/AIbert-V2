/** Shared manifest reader for native Expo config and ESM build tooling. */
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const FILE_BY_REGION = { cn: 'endpoint.json', global: 'endpoint.global.json', dev: 'endpoint.dev.json' };

function readEndpointManifestBaseUrl({ authRegion, manifestPath, requireCdn = true, allowMissing = false }) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') {
      if (allowMissing && !requireCdn) return '';
      throw new Error(`缺少 ${authRegion} 客户端端点清单: ${manifestPath}`);
    }
    if (error instanceof SyntaxError) {
      throw new Error(`客户端端点清单不是合法 JSON: ${manifestPath}`);
    }
    throw error;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`客户端端点清单必须是 JSON object: ${manifestPath}`);
  }
  if (!Number.isInteger(parsed.schemaVersion) || parsed.schemaVersion < 1) {
    throw new Error(`客户端端点清单 schemaVersion 非法: ${manifestPath}`);
  }
  const raw = parsed.cdnBaseUrl;
  if (raw === undefined || (typeof raw === 'string' && !raw.trim())) {
    if (!requireCdn) return '';
    throw new Error(`客户端端点清单缺少非空字段 cdnBaseUrl: ${manifestPath}`);
  }
  if (typeof raw !== 'string') {
    throw new Error(`客户端端点清单字段 cdnBaseUrl 必须是字符串: ${manifestPath}`);
  }
  const normalized = raw.trim().replace(/\/+$/, '');
  let url;
  try {
    url = new URL(normalized);
  } catch {
    throw new Error(`客户端端点清单字段 cdnBaseUrl 不是合法绝对 URL: ${manifestPath}`);
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error(`客户端端点清单字段 cdnBaseUrl 必须是无凭据 HTTPS URL，不能包含查询或片段: ${manifestPath}`);
  }
  return normalized;
}

function loadMobileClientBuildEnv({
  authRegion,
  endpointDir = process.env.AIBERT_MOBILE_ENDPOINT_DIR?.trim(),
  requireCdn = process.env.AIBERT_MOBILE_REQUIRE_ENDPOINT_CDN === '1',
  allowMissing,
} = {}) {
  const region = authRegion?.trim() || process.env.EXPO_PUBLIC_AIBERT_AUTH_REGION?.trim() || 'cn';
  if (!Object.hasOwn(FILE_BY_REGION, region)) {
    throw new Error(`Invalid AIbert auth region: ${region}; expected cn, global or dev`);
  }
  const manifestPath = path.resolve(REPO_ROOT, endpointDir || 'config', FILE_BY_REGION[region]);
  return Object.freeze({
    EXPO_PUBLIC_AIBERT_AUTH_REGION: region,
    EXPO_PUBLIC_ENDPOINT_MANIFEST_BASE_URL: readEndpointManifestBaseUrl({
      authRegion: region,
      manifestPath,
      requireCdn,
      allowMissing: allowMissing ?? (!endpointDir && region === 'dev'),
    }),
  });
}

module.exports = { loadMobileClientBuildEnv, readEndpointManifestBaseUrl };
