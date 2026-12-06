/**
 * 客户端构建期端点自举配置。
 *
 * 运行期业务端点的唯一事实源是 region 对应的 config/endpoint*.json；构建期烘焙
 * region 与 CN/Global 两份清单的 CDN 基址。基址直接取仓内正本的 cdnBaseUrl，
 * 避免再维护一份 production-endpoints.json 镜像。
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Node loads the CommonJS reader even when Vite bundles this wrapper as ESM.
const endpointConfig = createRequire(import.meta.url)('./client-endpoint-build-env.cjs');

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const CLIENT_BUILD_REGIONS = Object.freeze(['cn', 'global', 'dev']);

/** 规范化并校验构建 region。 */
export function resolveClientBuildRegion(authRegion) {
  const region = authRegion?.trim() || 'global';
  if (!CLIENT_BUILD_REGIONS.includes(region)) {
    throw new Error(`Invalid AIbert auth region: ${region}; expected cn, global or dev`);
  }
  return region;
}

/** 返回 region 对应的端点清单路径。 */
export function clientEndpointManifestPath(authRegion, repoRoot = REPO_ROOT, endpointDir) {
  const region = resolveClientBuildRegion(authRegion);
  const fileByRegion = { cn: 'endpoint.json', global: 'endpoint.global.json', dev: 'endpoint.dev.json' };
  return path.resolve(repoRoot, endpointDir || 'config', fileByRegion[region]);
}

/** 从端点清单读取 CDN 自举基址。默认要求显式配置。 */
export function loadEndpointManifestBaseUrl(options = {}) {
  const region = resolveClientBuildRegion(options.authRegion);
  return endpointConfig.readEndpointManifestBaseUrl({
    authRegion: region,
    manifestPath: clientEndpointManifestPath(region, options.repoRoot, options.endpointDir),
    requireCdn: options.requireCdn,
    allowMissing: options.allowMissing,
  });
}

/**
 * 返回当前构建区域之外的另一份受信任清单基址。CN/Global 互为对端；
 * dev 以 CN 身份运行，仍只把 Global 作为对端。
 */
export function loadPeerEndpointManifestBaseUrl(options = {}) {
  const region = resolveClientBuildRegion(options.authRegion);
  return loadEndpointManifestBaseUrl({
    ...options,
    authRegion: region === 'global' ? 'cn' : 'global',
  });
}

/** Desktop 正式构建所需的公开 Vite 变量。 */
export function desktopClientBuildEnv({ allowEnvOverride = true, authRegion, repoRoot, privateDeployment = false } = {}) {
  const region = resolveClientBuildRegion(
    authRegion ||
      process.env.AIBERT_AUTH_REGION?.trim() ||
      (allowEnvOverride ? process.env.VITE_AIBERT_AUTH_REGION?.trim() : ''),
  );
  if (privateDeployment) {
    return {
      VITE_AIBERT_AUTH_REGION: region,
      VITE_ENDPOINT_MANIFEST_BASE_URL: '',
      VITE_ENDPOINT_MANIFEST_PEER_BASE_URL: '',
    };
  }
  const override = allowEnvOverride
    ? process.env.VITE_ENDPOINT_MANIFEST_BASE_URL?.trim()
    : '';
  const peerOverride = allowEnvOverride
    ? process.env.VITE_ENDPOINT_MANIFEST_PEER_BASE_URL?.trim()
    : '';
  return {
    VITE_AIBERT_AUTH_REGION: region,
    VITE_ENDPOINT_MANIFEST_BASE_URL:
      override || loadEndpointManifestBaseUrl({ authRegion: region, repoRoot }),
    VITE_ENDPOINT_MANIFEST_PEER_BASE_URL:
      peerOverride || loadPeerEndpointManifestBaseUrl({ authRegion: region, repoRoot }),
  };
}

/** Mobile/EAS 构建所需的公开变量。 */
export function mobileClientBuildEnv({
  authRegion,
  repoRoot,
  endpointDir = process.env.AIBERT_MOBILE_ENDPOINT_DIR?.trim(),
  requireCdn = process.env.AIBERT_MOBILE_REQUIRE_ENDPOINT_CDN === '1',
} = {}) {
  const region = resolveClientBuildRegion(
    authRegion || process.env.EXPO_PUBLIC_AIBERT_AUTH_REGION?.trim(),
  );
  return {
    EXPO_PUBLIC_AIBERT_AUTH_REGION: region,
    EXPO_PUBLIC_ENDPOINT_MANIFEST_BASE_URL: loadEndpointManifestBaseUrl({
      authRegion: region,
      repoRoot,
      endpointDir,
      requireCdn,
      allowMissing: !endpointDir && region === 'dev',
    }),
  };
}

/**
 * The optional alternate region bases are emitted only for JS bundling.
 * Deployments may configure one region without cross-region discovery.
 * @param {{ authRegion?: string, repoRoot?: string, endpointDir?: string, requireCdn?: boolean }} [options]
 */
export function mobileClientBundleEnv({
  authRegion: configuredRegion,
  repoRoot,
  endpointDir = process.env.AIBERT_MOBILE_ENDPOINT_DIR?.trim(),
  requireCdn,
} = {}) {
  const buildEnv = mobileClientBuildEnv({ authRegion: configuredRegion, repoRoot, endpointDir, requireCdn });
  const authRegion = buildEnv.EXPO_PUBLIC_AIBERT_AUTH_REGION;
  const optionalEndpoint = { repoRoot, endpointDir, requireCdn: false, allowMissing: true };
  return {
    ...buildEnv,
    EXPO_PUBLIC_ENDPOINT_MANIFEST_PEER_BASE_URL: loadPeerEndpointManifestBaseUrl({ authRegion, ...optionalEndpoint }),
    ...(authRegion === 'dev'
      ? {
          EXPO_PUBLIC_CINDY_DEV_RELEASE_ENDPOINT_MANIFEST_BASE_URL:
            loadEndpointManifestBaseUrl({ authRegion: 'cn', ...optionalEndpoint }),
        }
      : {}),
  };
}

/**
 * 合并最终传给 Mobile bundling 子进程的环境。正式构建必须主动删除 runner
 * 可能残留的 AIbertDev Release 清单变量，不能只依赖 app.config.js 在子进程内清理。
 */
export function mobileClientBundleProcessEnv({
  authRegion,
  baseEnv = process.env,
  repoRoot,
  endpointDir = baseEnv.AIBERT_MOBILE_ENDPOINT_DIR?.trim(),
  requireCdn = baseEnv.AIBERT_MOBILE_REQUIRE_ENDPOINT_CDN === '1',
} = {}) {
  const bundleEnv = mobileClientBundleEnv({ authRegion, repoRoot, endpointDir, requireCdn });
  // These callers build installable iOS/Android Release bundles. Region "dev"
  // selects endpoints, not Babel's build mode. Do not inherit an agent/server's
  // development environment into the production Worklets transform.
  const env = { ...baseEnv, ...bundleEnv, NODE_ENV: 'production', BABEL_ENV: 'production' };
  if (bundleEnv.EXPO_PUBLIC_AIBERT_AUTH_REGION !== 'dev') {
    delete env.EXPO_PUBLIC_CINDY_DEV_RELEASE_ENDPOINT_MANIFEST_BASE_URL;
  }
  return env;
}
