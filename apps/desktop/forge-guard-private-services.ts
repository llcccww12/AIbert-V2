import type { Plugin } from 'vite';

/** Fail AIbert packaging if an upstream implementation re-enters the emitted module graph. */
export function guardPrivateServiceBundle(): Plugin {
  const upstreamModules = [
    /\/main\/(?:clientEndpointsService|endpointManifestLoader|endpointManifestCache)\.ts$/,
    /\/main\/log-upload\/(?:index|logSink|logUploadTarget|pendingMarkers)\.ts$/,
    /\/main\/performance-trace\/upload\.ts$/,
    /\/renderer\/(?:analytics\/tapdbClient\.ts|vendor\/tapdb\/)/,
    /\/renderer\/(?:cloud-login-entry\.tsx|features\/cloud-settings\/(?:CloudLoginWindowRoot|CloudInstanceLoginPage)\.tsx)$/,
  ];
  return {
    name: 'aibert-private-service-bundle',
    apply: 'build',
    generateBundle(_options, bundle) {
      for (const entry of Object.values(bundle)) {
        if (entry.type !== 'chunk') continue;
        for (const [id, module] of Object.entries(entry.modules)) {
          const normalized = id.replaceAll('\\', '/');
          if (module.renderedLength > 0 && upstreamModules.some((pattern) => pattern.test(normalized))) {
            this.error(`Upstream service must not ship in AIbert: ${normalized}`);
          }
        }
      }
    },
  };
}
