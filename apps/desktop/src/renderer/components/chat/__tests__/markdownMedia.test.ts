import { describe, expect, it } from 'vitest';

import { buildRemoteMediaUrl } from '../../../../shared/remoteMediaUrl';
import {
  isManagedMarkdownMediaUrl,
  isManagedMarkdownVideoUrl,
  markdownMediaFilename,
} from '../markdownMedia';

describe('managed Markdown media', () => {
  it.each([
    'aibert-media://blobs/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.mp4',
    'xdt-video://local/generated.webm',
    'aibert-remote-media://device/generated.mov?range=0-1',
  ])('recognizes %s as a video target', (url) => {
    expect(isManagedMarkdownVideoUrl(url)).toBe(true);
  });

  it.each([
    'aibert-media://blobs/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png',
    'https://example.com/generated.mp4',
    'aibert-media://blobs/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    undefined,
  ])('does not upgrade %s to a video target', (url) => {
    expect(isManagedMarkdownVideoUrl(url)).toBe(false);
  });

  it('decodes already encoded remote media URLs instead of looking for a visible extension', () => {
    const device = { kind: 'device', deviceId: 'dev-1' } as const;
    const encodedVideo = buildRemoteMediaUrl(device, 'xdt-video://local/generated.webm');
    const encodedImage = buildRemoteMediaUrl(device, 'aibert-media://blobs/aaaa.png');
    expect(isManagedMarkdownVideoUrl(encodedVideo)).toBe(true);
    expect(isManagedMarkdownVideoUrl(encodedImage)).toBe(false);
    expect(markdownMediaFilename(encodedVideo)).toBe('generated.webm');
  });

  it('prefers the Markdown alt text and falls back to the managed filename', () => {
    const url = 'aibert-media://blobs/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.mp4';
    expect(markdownMediaFilename(url, 'Seedance 雪景版 KV 动态预览')).toBe(
      'Seedance 雪景版 KV 动态预览',
    );
    expect(markdownMediaFilename(url)).toBe(
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.mp4',
    );
  });

  it('recognizes host-managed images without trusting local paths', () => {
    expect(isManagedMarkdownMediaUrl('aibert-media://blobs/image.png')).toBe(true);
    expect(isManagedMarkdownMediaUrl('xdt-image://local/image.png')).toBe(true);
    expect(isManagedMarkdownMediaUrl('/tmp/private.png')).toBe(false);
    expect(isManagedMarkdownMediaUrl('https://example.com/image.png')).toBe(false);
  });
});
