import { useEffect, useState } from 'react';

const DISMISSED_KEY = 'aibert:desktop-update-announcements';
const REFRESH_MS = 30 * 60 * 1_000;

function readDismissedVersions(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function useDesktopUpdateAnnouncement(scope: string | null, suspended: boolean) {
  const [notice, setNotice] = useState<{ scope: string; version: string | null } | null>(null);
  const [manual, setManual] = useState<{ scope: string; version: string } | null>(null);
  const [dismissed, setDismissed] = useState(readDismissedVersions);

  useEffect(() => {
    const fetchAnnouncement = window.electronAPI?.fetchDesktopUpdateAnnouncement;
    if (!scope || !fetchAnnouncement) return;
    let active = true;
    let pending = false;
    const refresh = () => {
      if (pending) return;
      pending = true;
      void fetchAnnouncement().then((version) => {
        if (active && version !== undefined) setNotice({ scope, version });
      }).catch(() => undefined).finally(() => { pending = false; });
    };
    refresh();
    window.addEventListener('focus', refresh);
    const timer = window.setInterval(() => {
      if (document.hasFocus()) refresh();
    }, REFRESH_MS);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
      window.clearInterval(timer);
    };
  }, [scope]);

  const version = notice?.scope === scope ? notice.version : null;
  const manuallyOpened = manual?.scope === scope && manual.version === version;
  return {
    version,
    open: Boolean(version && !suspended && (manuallyOpened || !dismissed.includes(version))),
    show() {
      if (scope && version) setManual({ scope, version });
    },
    dismiss() {
      if (version && !dismissed.includes(version)) {
        const next = [...dismissed, version].slice(-32);
        setDismissed(next);
        try {
          localStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
        } catch {
          // The in-memory dismissal still holds when this profile cannot store preferences.
        }
      }
      setManual(null);
    },
  };
}
