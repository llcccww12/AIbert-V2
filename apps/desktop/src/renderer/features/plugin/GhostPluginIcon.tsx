/**
 * Shared Plugin icon renderer for catalog, detail, and composer surfaces.
 * Real package assets win; missing, failed, and legacy scaffold assets use a theme-aware functional symbol.
 * Error fallback survives initial effects and resets when the image source changes.
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

import { ANTIGRAVITY_MARK_PATH, isAntigravityPluginId, isAntigravityPluginName } from '@aibert/maker-shared/branding';
import {
  CalendarDays,
  Code2,
  Image as ImageIcon,
  MessageCircle,
  Puzzle,
  Search,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore, type Ref } from 'react';

import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  subscribeDataOwnerGeneration,
  type DataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { cn } from '@/lib/utils';
import { isDepartmentPluginIconUrl } from '../../../shared/pluginMarket';
import {
  ghostFallbackIconKind,
  ghostPluginIconSource,
  type GhostFallbackIconKind,
} from './lib/ghostPluginViewModel';
import './plugin-motion.css';

const FALLBACK_ICONS: Record<GhostFallbackIconKind, LucideIcon> = {
  diagram: Workflow,
  media: ImageIcon,
  search: Search,
  communication: MessageCircle,
  code: Code2,
  calendar: CalendarDays,
  generic: Puzzle,
};

type GhostPluginIconSize = 'mini' | 'menu' | 'sm' | 'md' | 'detail';

const CONTAINER_CLASSES: Record<GhostPluginIconSize, string> = {
  mini: 'size-full rounded-[5px] border-0 shadow-none',
  menu: 'size-5 rounded-[7px] border-0 shadow-none',
  sm: 'size-8 rounded-[22%]',
  md: 'size-12 rounded-[22%]',
  detail: 'size-16 rounded-xl',
};

const SVG_ICON_CLASSES: Record<GhostPluginIconSize, string> = {
  mini: 'size-2.5 object-contain',
  menu: 'size-3 object-contain',
  sm: 'size-5 object-contain',
  md: 'size-8 object-contain',
  detail: 'size-10 object-contain',
};

const FALLBACK_ICON_CLASSES: Record<GhostPluginIconSize, string> = {
  mini: 'size-3',
  menu: 'size-3',
  sm: 'size-4',
  md: 'size-5',
  detail: 'size-7',
};

// Track only readiness. The browser still owns image loading and decoded bytes.
const LOADED_ICON_LIMIT = 512;
const loadedPublicIconSources = new Set<string>();
let loadedIconOwner: DataOwnerGeneration | undefined;

function rememberLoadedPublicIconSource(source: string, owner: DataOwnerGeneration): void {
  if (!/^https?:\/\//i.test(source) || !isDataOwnerGenerationCurrent(owner)) return;
  if (loadedIconOwner !== owner) {
    loadedPublicIconSources.clear();
    loadedIconOwner = owner;
  }
  loadedPublicIconSources.delete(source);
  loadedPublicIconSources.add(source);
  if (loadedPublicIconSources.size > LOADED_ICON_LIMIT) {
    const oldest = loadedPublicIconSources.values().next().value;
    if (oldest !== undefined) loadedPublicIconSources.delete(oldest);
  }
}

function isSvgIconSrc(src: string): boolean {
  return src.startsWith('data:image/svg+xml') || /\.svg(?:[?#]|$)/i.test(src);
}

function departmentIconSource(source?: string): string | undefined {
  if (!source || !/^https?:\/\//i.test(source)) return undefined;
  try {
    return isDepartmentPluginIconUrl(new URL(source)) ? source : undefined;
  } catch {
    return undefined;
  }
}

function useDepartmentIcon(owner: DataOwnerGeneration, source?: string, onError?: () => void): string | undefined {
  const [loaded, setLoaded] = useState<{ source: string; owner: DataOwnerGeneration; image: string }>();
  const errorHandler = useRef(onError);
  errorHandler.current = onError;
  useEffect(() => {
    if (!source || !owner.dataOwnerId) return;
    let current = true;
    const request = window.electronAPI?.pluginMarket?.departmentIcon?.(source);
    const receive = (image?: string) => {
      if (!current || !isDataOwnerGenerationCurrent(owner)) return;
      if (image) setLoaded({ source, owner, image });
      else errorHandler.current?.();
    };
    void request?.then(receive, () => receive());
    return () => { current = false; };
  }, [source, owner]);
  return loaded?.source === source && loaded?.owner === owner ? loaded.image : undefined;
}

export function GhostPluginIcon({
  iconDataUrl,
  iconId,
  iconName,
  officialCatalog = false,
  fallbackKind,
  iconContainerRef,
  onIconLoad,
  onIconLoadError,
  size = 'md',
}: {
  iconDataUrl?: string;
  iconId: string;
  iconName: string;
  officialCatalog?: boolean;
  fallbackKind?: GhostFallbackIconKind;
  iconContainerRef?: Ref<HTMLSpanElement>;
  onIconLoad?: () => void;
  onIconLoadError?: () => void;
  size?: GhostPluginIconSize;
}) {
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const departmentSource = departmentIconSource(iconDataUrl);
  const departmentIcon = useDepartmentIcon(owner, departmentSource, onIconLoadError);
  const source = ghostPluginIconSource(departmentSource ? departmentIcon : iconDataUrl);
  const [imageState, setImageState] = useState({ source, failed: false, loaded: false });
  // Reset with the source, before committing the image. A passive reset can
  // otherwise erase an error delivered before the first effect runs.
  if (imageState.source !== source) {
    setImageState({ source, failed: false, loaded: false });
  }
  const failed = imageState.source === source && imageState.failed;
  const antigravity = isAntigravityPluginId(iconId) || (officialCatalog && isAntigravityPluginName(iconName));
  const resolvedIconDataUrl = failed ? undefined : source;
  const ready = Boolean(resolvedIconDataUrl?.startsWith('data:') ||
    (resolvedIconDataUrl && !departmentSource && loadedIconOwner === owner && loadedPublicIconSources.has(resolvedIconDataUrl)) ||
    (imageState.source === source && imageState.loaded));
  const svg = resolvedIconDataUrl ? isSvgIconSrc(resolvedIconDataUrl) : false;
  const FallbackIcon = FALLBACK_ICONS[fallbackKind ?? ghostFallbackIconKind(iconName, iconId)];

  return (
    <span
      ref={iconContainerRef}
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center overflow-hidden border-[0.5px] border-[var(--border-default)]',
        resolvedIconDataUrl && ready
          ? 'bg-[var(--plugin-icon-surface)]'
          : 'bg-[var(--surface-elevated)] text-[var(--text-secondary)]',
        CONTAINER_CLASSES[size],
      )}
    >
      {resolvedIconDataUrl ? (
        <>
          <img
            src={resolvedIconDataUrl}
            alt=""
            draggable={false}
            referrerPolicy="no-referrer"
            onLoad={() => {
              if (!departmentSource) rememberLoadedPublicIconSource(resolvedIconDataUrl, owner);
              setImageState({ source, failed: false, loaded: true });
              onIconLoad?.();
            }}
            onError={() => {
              if (!departmentSource && loadedIconOwner === owner) loadedPublicIconSources.delete(resolvedIconDataUrl);
              setImageState({ source, failed: true, loaded: false });
              onIconLoadError?.();
            }}
            className={cn(
              svg ? SVG_ICON_CLASSES[size] : 'size-full object-cover',
              iconId === 'aibert-github' && 'plugin-icon--github',
              !ready && 'opacity-0',
            )}
          />
          {!ready && (
            <FallbackIcon aria-hidden="true" strokeWidth={1.7}
              className={cn(FALLBACK_ICON_CLASSES[size], 'pointer-events-none absolute')} />
          )}
        </>
      ) : antigravity ? (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={SVG_ICON_CLASSES[size]}>
          <path d={ANTIGRAVITY_MARK_PATH} />
        </svg>
      ) : (
        <FallbackIcon
          aria-hidden="true"
          strokeWidth={1.7}
          className={FALLBACK_ICON_CLASSES[size]}
        />
      )}
    </span>
  );
}
