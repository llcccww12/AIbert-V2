import { ALBERT_DESKTOP_BRAND } from '@aibert/maker-shared/branding';
import type { WallpaperId } from '@/../shared/appearanceSettings';
import wallpaperManifest from '@/../shared/wallpaper-video-manifest.json';
import cindyWindow from '@/assets/wallpapers/previews/aibert-window.webp';
import cindyStudio from '@/assets/wallpapers/previews/aibert-studio.webp';
import cindyDream from '@/assets/wallpapers/previews/aibert-dream.webp';
import cindyWhisper from '@/assets/wallpapers/thumbnails/aibert-whisper.webp';
import cindyNeon from '@/assets/wallpapers/thumbnails/aibert-neon.webp';
import cindyPrism from '@/assets/wallpapers/thumbnails/aibert-prism.webp';
import cindyNightGlance from '@/assets/wallpapers/thumbnails/aibert-night-glance.webp';
import cindyScarletStroll from '@/assets/wallpapers/thumbnails/aibert-scarlet-stroll.webp';
import nightLaunch from '@/assets/wallpapers/thumbnails/night-launch.webp';
import silentOrbits from '@/assets/wallpapers/thumbnails/silent-orbits.webp';
import duneDawn from '@/assets/wallpapers/thumbnails/dune-dawn.webp';
import planetDawn from '@/assets/wallpapers/thumbnails/planet-dawn.webp';
import indigoFolds from '@/assets/wallpapers/thumbnails/indigo-folds.webp';
import duneSphere from '@/assets/wallpapers/thumbnails/dune-sphere.webp';
import oceanClouds from '@/assets/wallpapers/thumbnails/ocean-clouds.webp';
import roseQuartz from '@/assets/wallpapers/thumbnails/rose-quartz.webp';
import albertGlasslight from '@/assets/wallpapers/albert/glasslight.webp';
import albertMoonrise from '@/assets/wallpapers/albert/moonrise.webp';
import albertDawn from '@/assets/wallpapers/albert/dawn.webp';
import albertTide from '@/assets/wallpapers/albert/tide.webp';
import albertRidge from '@/assets/wallpapers/albert/ridge.webp';
import nightLaunchFull from '@/assets/wallpapers/night-launch.webp';
import silentOrbitsFull from '@/assets/wallpapers/silent-orbits.webp';
import duneDawnFull from '@/assets/wallpapers/dune-dawn.webp';
import planetDawnFull from '@/assets/wallpapers/planet-dawn.webp';
import indigoFoldsFull from '@/assets/wallpapers/indigo-folds.webp';
import duneSphereFull from '@/assets/wallpapers/dune-sphere.webp';
import oceanCloudsFull from '@/assets/wallpapers/ocean-clouds.webp';
import roseQuartzFull from '@/assets/wallpapers/rose-quartz.webp';

/** Albert bundles its artwork for offline use. */
export function isCdnWallpaper(id: WallpaperId): id is keyof typeof wallpaperManifest {
  return (
    !ALBERT_DESKTOP_BRAND &&
    Object.hasOwn(wallpaperManifest, id) &&
    wallpaperManifest[id as keyof typeof wallpaperManifest].delivery === 'cdn'
  );
}

export function isSceneWallpaper(id: WallpaperId): boolean {
  return (
    !ALBERT_DESKTOP_BRAND &&
    Object.hasOwn(wallpaperManifest, id) &&
    'sha256' in wallpaperManifest[id as keyof typeof wallpaperManifest]
  );
}

/** Decorative artwork; the application applies a theme-derived readability veil. */
const BUILTIN_WALLPAPER_BACKGROUNDS: Partial<Record<WallpaperId, string>> = {
  'cindy-window': `url("${cindyWindow}")`,
  'cindy-studio': `url("${cindyStudio}")`,
  'cindy-dream': `url("${cindyDream}")`,
  'cindy-whisper': `url("${cindyWhisper}")`,
  'cindy-neon': `url("${cindyNeon}")`,
  'cindy-prism': `url("${cindyPrism}")`,
  'cindy-night-glance': `url("${cindyNightGlance}")`,
  'cindy-scarlet-stroll': `url("${cindyScarletStroll}")`,
  'night-launch': `url("${nightLaunch}")`,
  'silent-orbits': `url("${silentOrbits}")`,
  'dune-dawn': `url("${duneDawn}")`,
  'planet-dawn': `url("${planetDawn}")`,
  'indigo-folds': `url("${indigoFolds}")`,
  'dune-sphere': `url("${duneSphere}")`,
  'ocean-clouds': `url("${oceanClouds}")`,
  'rose-quartz': `url("${roseQuartz}")`,
};

// Stable selection IDs are shared with the appearance store and legacy exports.
const ALBERT_WALLPAPERS: Partial<Record<WallpaperId, { asset: string; label: string }>> = {
  'cindy-whisper': { asset: albertGlasslight, label: 'albert-glasslight' },
  'cindy-night-glance': { asset: albertMoonrise, label: 'albert-moonrise' },
  'cindy-scarlet-stroll': { asset: albertDawn, label: 'albert-dawn' },
  'cindy-neon': { asset: albertTide, label: 'albert-tide' },
  'cindy-prism': { asset: albertRidge, label: 'albert-ridge' },
};

const ALBERT_RETIRED_ID_ALIASES: Partial<Record<WallpaperId, WallpaperId>> = {
  'cindy-window': 'cindy-whisper',
  'cindy-studio': 'cindy-scarlet-stroll',
  'cindy-dream': 'cindy-night-glance',
};

const LOCAL_WALLPAPER_IMAGES: Partial<Record<WallpaperId, string>> = {
  'night-launch': nightLaunchFull,
  'silent-orbits': silentOrbitsFull,
  'dune-dawn': duneDawnFull,
  'planet-dawn': planetDawnFull,
  'indigo-folds': indigoFoldsFull,
  'dune-sphere': duneSphereFull,
  'ocean-clouds': oceanCloudsFull,
  'rose-quartz': roseQuartzFull,
};

export function wallpaperPickerId(id: WallpaperId): WallpaperId {
  return ALBERT_DESKTOP_BRAND ? ALBERT_RETIRED_ID_ALIASES[id] ?? id : id;
}

export function wallpaperOptionLabelKey(id: WallpaperId): string {
  const label = ALBERT_DESKTOP_BRAND ? ALBERT_WALLPAPERS[wallpaperPickerId(id)]?.label : undefined;
  return `settings.appearance.wallpaper.options.${label ?? id}`;
}

export function getBuiltinWallpaperBackground(id: WallpaperId): string | undefined {
  if (ALBERT_DESKTOP_BRAND) {
    const asset = ALBERT_WALLPAPERS[wallpaperPickerId(id)]?.asset ?? LOCAL_WALLPAPER_IMAGES[id];
    return asset && `url("${asset}")`;
  }
  return BUILTIN_WALLPAPER_BACKGROUNDS[id];
}

export function getBuiltinWallpaperPreview(id: WallpaperId): string | undefined {
  const asset = ALBERT_DESKTOP_BRAND ? ALBERT_WALLPAPERS[wallpaperPickerId(id)]?.asset : undefined;
  return asset ? `url("${asset}")` : BUILTIN_WALLPAPER_BACKGROUNDS[id];
}
