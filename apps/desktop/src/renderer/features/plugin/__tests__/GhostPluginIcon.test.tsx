/**
 * Regression coverage for signed Plugin icon failure and recovery.
 * @vitest-environment jsdom
 */

import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { createRef, useLayoutEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { GhostPluginIcon } from '../GhostPluginIcon';
import { LEGACY_SCAFFOLD_ICON_DATA_URL } from './fixtures/legacyScaffoldIcon';

describe('GhostPluginIcon', () => {
  // Unit regression: a department URL used to flow directly to img without an account grant.
  // Public URL tests cannot catch that bypass, or a response arriving across an account change.
  it('renders a department package image through the account bridge and clears it on account change', async () => {
    const url = 'https://market.test/api/public/v1/plugin-object?kind=department-icon';
    const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNwcHD4DwADRAHA6ce2AgAAAABJRU5ErkJggg==';
    const departmentIcon = vi.fn<(url: string) => Promise<string | undefined>>()
      .mockResolvedValueOnce(image)
      .mockResolvedValue(undefined);
    vi.stubGlobal('electronAPI', { pluginMarket: { departmentIcon } });
    setDataOwnerGeneration('member', 1);
    try {
      const { container } = render(
        <GhostPluginIcon iconDataUrl={url} iconId="department-demo" iconName="Department demo" />,
      );
      expect(container.querySelector('img')).toBeNull();
      await waitFor(() => expect(container.querySelector('img')?.getAttribute('src')).toBe(image));
      expect(departmentIcon).toHaveBeenCalledWith(url);
      await act(async () => setDataOwnerGeneration('other-department', 2));
      expect(container.querySelector('img')).toBeNull();
      expect(container.querySelector('svg')).not.toBeNull();
    } finally {
      await act(async () => setDataOwnerGeneration(null, 0));
      vi.unstubAllGlobals();
    }
  });
  // 旧脚手架 PNG 曾被当作有效图标；签名 URL 失败用例不覆盖此输入。Tier: unit。
  it('uses a functional symbol for the historical scaffold PNG and accepts an author replacement', () => {
    const onIconLoadError = vi.fn();
    const { container, rerender } = render(
      <GhostPluginIcon
        iconDataUrl={LEGACY_SCAFFOLD_ICON_DATA_URL}
        iconId="torch-announcements"
        iconName="火炬公告审核"
        onIconLoadError={onIconLoadError}
      />,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('svg')).not.toBeNull();
    expect(onIconLoadError).not.toHaveBeenCalled();

    // A different solid PNG is still an author asset, not the known historical placeholder.
    const replacement =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNwcHD4DwADRAHA6ce2AgAAAABJRU5ErkJggg==';
    rerender(
      <GhostPluginIcon
        iconDataUrl={replacement}
        iconId="torch-announcements"
        iconName="火炬公告审核"
      />,
    );
    expect(container.querySelector('img')?.getAttribute('src')).toBe(replacement);
  });

  it('requests metadata renewal after a signed URL fails and accepts the replacement URL', () => {
    const onIconLoadError = vi.fn();
    const { container, rerender } = render(
      <GhostPluginIcon
        iconDataUrl="https://oss.example/old-icon?signature=old"
        iconId="aibert-github"
        iconName="GitHub"
        onIconLoadError={onIconLoadError}
      />,
    );

    fireEvent.error(container.querySelector('img')!);
    expect(onIconLoadError).toHaveBeenCalledTimes(1);
    expect(container.querySelector('img')).toBeNull();

    rerender(
      <GhostPluginIcon
        iconDataUrl="https://oss.example/new-icon?signature=new"
        iconId="aibert-github"
        iconName="GitHub"
        onIconLoadError={onIconLoadError}
      />,
    );
    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      'https://oss.example/new-icon?signature=new',
    );
  });
});

// Unit / #10875 CI investigation: the initial passive reset could overwrite an
// image error delivered during layout. Existing tests only errored after effects.
// Keep the real renderer/event path and require fallback before URL renewal.
it('retains fallback when an image error arrives before initial passive effects', () => {
  const onIconLoadError = vi.fn();
  function EarlyError() {
    const ref = createRef<HTMLSpanElement>();
    useLayoutEffect(() => {
      ref.current?.querySelector('img')?.dispatchEvent(new Event('error'));
    }, []);
    return <GhostPluginIcon iconId="tool-0" iconName="Tool 0"
      iconDataUrl="https://icons.invalid/old" iconContainerRef={ref}
      onIconLoadError={onIconLoadError} />;
  }
  const { container } = render(<EarlyError />);
  expect(onIconLoadError).toHaveBeenCalledTimes(1);
  expect(container.querySelector('img')).toBeNull();
  expect(container.querySelector('svg')).not.toBeNull();
});

// Unit / upstream #17449: failed-URL tests only cover the finished error state.
// A signed URL waiting for its first load must still show the functional symbol.
it('shows the functional symbol while a network icon is loading', () => {
  const onIconLoad = vi.fn();
  const { container } = render(<GhostPluginIcon iconId="tool-0" iconName="Tool 0"
    iconDataUrl="https://icons.invalid/slow" onIconLoad={onIconLoad} />);
  expect(container.querySelector('svg')).not.toBeNull();
  fireEvent.load(container.querySelector('img')!);
  expect(onIconLoad).toHaveBeenCalledTimes(1);
  expect(container.querySelector('svg')).toBeNull();
});

// Regression for the shared icon cache (standard): remounting the same URL
// previously reinstated the loading symbol. A different account must start fresh.
it('reuses a successfully loaded public icon only in the current account', () => {
  const url = 'https://icons.invalid/already-loaded.png';
  const icon = <GhostPluginIcon iconId="tool-0" iconName="Tool 0" iconDataUrl={url} />;
  act(() => setDataOwnerGeneration('first-icon-account', 1));
  try {
    const first = render(icon);
    fireEvent.load(first.container.querySelector('img')!);
    first.unmount();
    const second = render(icon);
    expect(second.container.querySelector('svg')).toBeNull();
    expect(second.container.querySelector('img')?.classList.contains('opacity-0')).toBe(false);
    second.unmount();

    act(() => setDataOwnerGeneration('second-icon-account', 2));
    const other = render(icon);
    expect(other.container.querySelector('svg')).not.toBeNull();
    expect(other.container.querySelector('img')?.classList.contains('opacity-0')).toBe(true);
  } finally {
    act(() => setDataOwnerGeneration(null, 0));
  }
});
