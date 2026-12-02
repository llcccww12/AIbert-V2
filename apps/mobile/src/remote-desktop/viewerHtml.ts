import { remoteDesktopViewerHtml as createHtml } from "@aibert/maker-shared/remote-desktop-mobile";
import {
  DESKTOP_KEY_CODES,
  REMOTE_DESKTOP_NETWORK,
  REMOTE_DESKTOP_ICE_SERVERS,
} from "@aibert/device-link";
export function remoteDesktopViewerHtml(
  surface: string,
  foreground: string,
  nativeMedia = false,
): string {
  return createHtml(surface, foreground, {
    net: REMOTE_DESKTOP_NETWORK,
    iceServers: REMOTE_DESKTOP_ICE_SERVERS,
    keyCodes: DESKTOP_KEY_CODES,
    nativeMedia,
  });
}
