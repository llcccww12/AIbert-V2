import { app } from 'electron';
import { parsePluginObjectUrl, type PluginObjectUrlOptions } from '@aibert/plugin-protocol';
import { getPluginMarketBaseUrl, privatePluginMarket } from './endpoint.js';

declare const __AIBERT_DESKTOP_ISOLATED_RELEASE__: boolean;

/** Limit HTTP to the matching local storage adapter or isolated AIbert market. */
export function pluginObjectUrlOptions(): PluginObjectUrlOptions | undefined {
  const isolated = privatePluginMarket && typeof __AIBERT_DESKTOP_ISOLATED_RELEASE__ !== 'undefined' &&
    __AIBERT_DESKTOP_ISOLATED_RELEASE__;
  if (app.isPackaged !== false && !isolated) return undefined;
  try {
    const endpoint = new URL(getPluginMarketBaseUrl());
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) ||
      (privatePluginMarket && endpoint.hostname.endsWith('.localhost'));
    if (endpoint.protocol === 'http:' && loopback && !endpoint.username && !endpoint.password && !endpoint.hash) {
      return privatePluginMarket ? { isolatedMarketOrigin: endpoint.origin } : { developmentObjectOrigin: endpoint.origin };
    }
  } catch { /* Missing or invalid endpoint never enables HTTP. */ }
  return undefined;
}

export function pluginObjectUrlAllowed(url: string, options: PluginObjectUrlOptions | undefined): boolean {
  try { parsePluginObjectUrl(url, 'download.url', options); return true; } catch { return false; }
}
