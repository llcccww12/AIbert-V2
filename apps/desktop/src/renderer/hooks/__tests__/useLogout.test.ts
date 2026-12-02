// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useLogout } from '../useLogout';
import type { AlbertAccountProfile } from '../../../shared/albertAccountProfile';

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  logout: vi.fn(),
  exitLocalMode: vi.fn(),
  albertProfile: null as AlbertAccountProfile | null,
  toastError: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    logout: mocks.logout,
    albertProfile: mocks.albertProfile,
    exitLocalMode: mocks.exitLocalMode,
  }),
}));

vi.mock('@/components/ui/confirm-dialog-provider', () => ({
  useConfirmDialog: () => ({ confirm: mocks.confirm }),
}));

vi.mock('@/lib/toast', () => ({
  toast: { error: mocks.toastError },
}));

describe('useLogout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.albertProfile = null;
  });

  it('does not log out when confirmation is cancelled', async () => {
    mocks.confirm.mockResolvedValue(false);
    const { result } = renderHook(() => useLogout());

    await act(async () => {
      await result.current.handleLogout();
    });

    expect(mocks.logout).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it('logs out after confirmation without showing an error', async () => {
    mocks.confirm.mockResolvedValue(true);
    mocks.logout.mockResolvedValue(undefined);
    const { result } = renderHook(() => useLogout());

    await act(async () => {
      await result.current.handleLogout();
    });

    expect(mocks.logout).toHaveBeenCalledOnce();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it('contains credential-store failures and shows a retryable fallback', async () => {
    mocks.confirm.mockResolvedValue(true);
    mocks.logout.mockRejectedValue(
      new Error('Error invoking remote method: Error: [CREDENTIAL_STORE_UNAVAILABLE] vault locked'),
    );
    const { result } = renderHook(() => useLogout());

    await act(async () => {
      await expect(result.current.handleLogout()).resolves.toBeUndefined();
    });

    expect(mocks.toastError).toHaveBeenCalledWith('ipcError.INTERNAL');
  });

  it('exits the private AIbert session after confirmation', async () => {
    mocks.albertProfile = { id: 'member', name: 'Member', email: 'member@example.test', avatar: null };
    mocks.confirm.mockResolvedValue(true);
    mocks.exitLocalMode.mockResolvedValue(undefined);
    const { result } = renderHook(() => useLogout());

    await act(async () => {
      await result.current.handleLogout();
    });

    expect(mocks.exitLocalMode).toHaveBeenCalledOnce();
    expect(mocks.logout).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });
});
