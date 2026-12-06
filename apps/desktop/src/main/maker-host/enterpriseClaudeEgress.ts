import { refreshAlbertPersonalSubscriptionPolicy } from '../albertSubscriptionPolicy.js';
import { getAlbertWorkspace, type AlbertWorkspace } from '../albertWorkspace.js';
import { startGuardedCliProxyBridge } from './cli-proxy-bridge.js';
import { resolveDesktopOutboundProxy } from './outbound-proxy-resolver.js';

let pending: {
  workspace: AlbertWorkspace;
  bridge: ReturnType<typeof startGuardedCliProxyBridge>;
} | undefined;

export async function resolveClaudeSubscriptionNetworkEnv(): Promise<Record<string, string>> {
  const workspace = getAlbertWorkspace();
  if (!workspace || !(await refreshAlbertPersonalSubscriptionPolicy()) || getAlbertWorkspace() !== workspace) {
    throw new Error('Your enterprise account does not currently allow personal subscriptions.');
  }
  if (pending?.workspace !== workspace) {
    void pending?.bridge.then(bridge => bridge.close(), () => {});
    const bridge = startGuardedCliProxyBridge(
      resolveDesktopOutboundProxy,
      async () => getAlbertWorkspace() === workspace &&
        await refreshAlbertPersonalSubscriptionPolicy() && getAlbertWorkspace() === workspace,
    );
    const entry = { workspace, bridge };
    pending = entry;
    void bridge.catch(() => { if (pending === entry) pending = undefined; });
  }
  const { endpoint } = await pending.bridge;
  return {
    HTTPS_PROXY: endpoint, https_proxy: endpoint, HTTP_PROXY: endpoint, http_proxy: endpoint,
    ALL_PROXY: endpoint, all_proxy: endpoint,
    NO_PROXY: '127.0.0.1,localhost,::1', no_proxy: '127.0.0.1,localhost,::1',
    AIBERT_CLAUDE_GUARDED_PROXY: '1',
  };
}
