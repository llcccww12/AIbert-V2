// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDesktopUpdateAnnouncement } from '../useDesktopUpdateAnnouncement';

// 新契约 / unit：经真实 hook 验证发布提醒、已读偏好和企业切换。已有更新说明测试
// 不区分后台撤下与临时断线。最小输入为版本、网络失败和一次账号切换的迟到响应。
describe('desktop update announcement', () => {
  const fetchAnnouncement = vi.fn<() => Promise<string | null | undefined>>();

  beforeEach(() => {
    fetchAnnouncement.mockReset();
    localStorage.clear();
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { fetchDesktopUpdateAnnouncement: fetchAnnouncement },
    });
  });
  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(window, 'electronAPI');
  });

  it('keeps the flame after dismissal and offers the same update only when reopened', async () => {
    fetchAnnouncement.mockResolvedValue('1.0.1');
    const first = renderHook(() => useDesktopUpdateAnnouncement('account-a', false));
    await waitFor(() => expect(first.result.current.open).toBe(true));
    act(() => first.result.current.dismiss());
    expect(first.result.current).toMatchObject({ open: false, version: '1.0.1' });

    first.unmount();
    const current = renderHook(() => useDesktopUpdateAnnouncement('account-a', false));
    await waitFor(() => expect(current.result.current).toMatchObject({ open: false, version: '1.0.1' }));
    act(() => current.result.current.show());
    expect(current.result.current.open).toBe(true);
    act(() => current.result.current.dismiss());

    await act(async () => {
      fetchAnnouncement.mockResolvedValue(undefined);
      window.dispatchEvent(new Event('focus'));
    });
    expect(current.result.current.version).toBe('1.0.1');
    await act(async () => {
      fetchAnnouncement.mockResolvedValue(null);
      window.dispatchEvent(new Event('focus'));
    });
    expect(current.result.current.version).toBeNull();
  });

  it('waits for existing dialogs and ignores a response from a previous account', async () => {
    const oldAccount = Promise.withResolvers<string>();
    fetchAnnouncement.mockReturnValueOnce(oldAccount.promise).mockResolvedValue('1.0.2');
    const { result, rerender } = renderHook(
      ({ scope, suspended }) => useDesktopUpdateAnnouncement(scope, suspended),
      { initialProps: { scope: 'account-a', suspended: true } },
    );
    rerender({ scope: 'account-b', suspended: true });
    await waitFor(() => expect(result.current).toMatchObject({ version: '1.0.2', open: false }));
    await act(async () => oldAccount.resolve('1.0.1'));
    rerender({ scope: 'account-b', suspended: false });
    expect(result.current).toMatchObject({ version: '1.0.2', open: true });
  });
});
