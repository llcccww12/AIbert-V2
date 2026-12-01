// @vitest-environment jsdom

/**
 * Unit: the AIbert feedback page is the production submission entry point. The
 * old Issue Tracker never exercised authenticated server feedback. The smallest
 * regressions are a prefilled draft sending itself, a failed submit losing its
 * retry key/draft, or an empty request leaving the form.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlbertFeedbackInput, AlbertFeedbackResult } from '@/../shared/albertFeedback';
import { AlbertFeedbackPage } from '../AlbertFeedbackPage';

const mocks = vi.hoisted(() => ({ signIn: vi.fn(async () => undefined), error: vi.fn() }));
vi.mock('@/components/layout/windowDrag', () => ({ InvisibleWindowDragStrip: () => null }));
vi.mock('@/features/cc-agent/useRegisterCCAgentSidebar', () => ({ useRegisterCCAgentSidebar: () => undefined }));
vi.mock('@/hooks/useProductSignIn', () => ({ useProductSignIn: () => mocks.signIn }));
vi.mock('@/lib/toast', () => ({ toast: { error: mocks.error } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const submit = vi.fn<(input: AlbertFeedbackInput) => Promise<AlbertFeedbackResult>>();
const availability = vi.fn<() => ReturnType<typeof window.electronAPI.getAlbertFeedbackAvailability>>();

function open(content?: string) {
  render(
    <MemoryRouter initialEntries={[{ pathname: '/issues', state: { albertFeedbackContent: content } }]}>
      <AlbertFeedbackPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  submit.mockReset();
  availability.mockResolvedValue('ready');
  vi.stubGlobal('electronAPI', { getAlbertFeedbackAvailability: availability, submitAlbertFeedback: submit });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AIbert feedback page', () => {
  it('keeps the command draft unsent, then reuses the exact submission on retry', async () => {
    // The native preview and some app origins lack the secure-context randomUUID API.
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
    submit.mockResolvedValueOnce({ ok: false, reason: 'failed' }).mockResolvedValueOnce({ ok: true, id: 'receipt' });
    open('  Mouse stops responding  ');

    const form = await screen.findByTestId('albert-feedback-form');
    const content = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'albertFeedback.content' });
    expect(content.value).toBe('  Mouse stops responding  ');
    expect(submit).not.toHaveBeenCalled();

    fireEvent.submit(form);
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('albertFeedback.failed'));
    expect(content.value).toBe('  Mouse stops responding  ');
    fireEvent.submit(form);

    expect(await screen.findByText('albertFeedback.sent')).toBeTruthy();
    expect(content.value).toBe('');
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[0]?.[0]).toMatchObject({ category: 'bug', content: 'Mouse stops responding' });
    expect(submit.mock.calls[0]?.[0].idempotencyKey).toBeTruthy();
    expect(submit.mock.calls[1]?.[0]).toEqual(submit.mock.calls[0]?.[0]);
  });

  it('keeps an empty submission local and focuses the field to correct it', async () => {
    open();
    fireEvent.submit(await screen.findByTestId('albert-feedback-form'));

    expect(screen.getByText('albertFeedback.contentRequired')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'albertFeedback.content' }));
    expect(submit).not.toHaveBeenCalled();
  });

  it('asks for product sign-in if no feedback session is available', async () => {
    availability.mockResolvedValueOnce('sign-in');
    open();

    fireEvent.click(await screen.findByRole('button', { name: 'settings.userProfile.local.signIn' }));
    expect(screen.getByText('albertFeedback.signInRequired')).toBeTruthy();
    expect(screen.queryByTestId('albert-feedback-form')).toBeNull();
    expect(mocks.signIn).toHaveBeenCalledOnce();
    expect(await screen.findByTestId('albert-feedback-form')).toBeTruthy();
    expect(submit).not.toHaveBeenCalled();
  });
});
