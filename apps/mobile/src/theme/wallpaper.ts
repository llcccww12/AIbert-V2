import { createContext, useContext } from 'react';
import type { ThemeMode } from './tokens';
import type { ImagePickerAsset } from 'expo-image-picker';

export function supportsAppWallpaper(platform: string) {
  return platform === 'ios';
}

// The focal point keeps the subject in view as a full-width landscape scene
// is cropped for a portrait phone viewport.
export const wallpaperSources = {
  'albert-dunes': {
    focus: 0.5,
    image: () => require('../../assets/wallpapers/albert-dunes.webp'),
    video: () => undefined,
    tile: () => require('../../assets/wallpapers/albert-dunes.webp'),
  },
  'whisper': {
    focus: 0.67,
    image: () => require('../../assets/wallpapers/aibert-whisper.jpg'),
    video: () => require('../../assets/wallpapers/aibert-whisper.mp4'),
    tile: () => require('../../assets/wallpapers/aibert-whisper-tile.jpg'),
  },
  'night-glance': {
    focus: 0.32,
    image: () => require('../../assets/wallpapers/aibert-night-glance.jpg'),
    video: () => require('../../assets/wallpapers/aibert-night-glance.mp4'),
    tile: () => require('../../assets/wallpapers/aibert-night-glance-tile.jpg'),
  },
  'scarlet-stroll': {
    focus: 0.6,
    image: () => require('../../assets/wallpapers/aibert-scarlet-stroll.jpg'),
    video: () => require('../../assets/wallpapers/aibert-scarlet-stroll.mp4'),
    tile: () => require('../../assets/wallpapers/aibert-scarlet-stroll-tile.jpg'),
  },
  'neon': {
    focus: 0.52,
    image: () => require('../../assets/wallpapers/aibert-neon.jpg'),
    video: () => require('../../assets/wallpapers/aibert-neon.mp4'),
    tile: () => require('../../assets/wallpapers/aibert-neon-tile.jpg'),
  },
  'prism': {
    focus: 0.59,
    image: () => require('../../assets/wallpapers/aibert-prism.jpg'),
    video: () => require('../../assets/wallpapers/aibert-prism.mp4'),
    tile: () => require('../../assets/wallpapers/aibert-prism-tile.jpg'),
  },
};

export type SceneId = keyof typeof wallpaperSources;
export const availableWallpaperScenes = Object.keys(wallpaperSources) as SceneId[];
export type WallpaperId = 'none' | 'custom' | SceneId;
export type CustomWallpaperFile = {
  id: string; width: number; height: number; video: 'mp4' | 'mov' | 'm4v' | null;
};
export type CustomWallpaper = CustomWallpaperFile & { imageUri: string; videoUri: string | null };
export type WallpaperChoice = { selected: WallpaperId; dynamic: boolean; custom: CustomWallpaper | null };
export const defaultWallpaper: WallpaperChoice = { selected: 'none', dynamic: false, custom: null };
export const WallpaperContext = createContext({
  ...defaultWallpaper,
  select: async (_id: WallpaperId, _dynamic?: boolean): Promise<void> => undefined,
  importCustom: async (_asset: ImagePickerAsset): Promise<void> => undefined,
  removeCustom: async (): Promise<void> => undefined,
});
export const useWallpaper = () => useContext(WallpaperContext);

// Desktop's in-page surfaces tint the canvas at 72% in Light and 64% in Dark.
// Only the fill is translucent. The mobile surface tokens are six-digit hex.
export function wallpaperRaisedFill(surface: string, mode: ThemeMode) {
  return surface + (mode === 'dark' ? 'A3' : 'B8');
}
