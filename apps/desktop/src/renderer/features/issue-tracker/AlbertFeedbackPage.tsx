import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Paperclip, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';

import { InvisibleWindowDragStrip } from '@/components/layout/windowDrag';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Textarea } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Tip } from '@/components/ui/tooltip';
import { useRegisterCCAgentSidebar } from '@/features/cc-agent/useRegisterCCAgentSidebar';
import { useProductSignIn } from '@/hooks/useProductSignIn';
import { toast } from '@/lib/toast';
import {
  ALBERT_FEEDBACK_CATEGORIES,
  ALBERT_FEEDBACK_MAX_CONTENT,
  ALBERT_FEEDBACK_MAX_IMAGES,
  ALBERT_FEEDBACK_MAX_IMAGE_BYTES,
  type AlbertFeedbackAvailability,
  type AlbertFeedbackInput,
} from '@/../shared/albertFeedback';

const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];

export function AlbertFeedbackPage() {
  const { t } = useTranslation();
  const { state } = useLocation();
  useRegisterCCAgentSidebar();
  const signIn = useProductSignIn('/issues');
  const [availabilityRevision, setAvailabilityRevision] = useState(0);
  const [availability, setAvailability] = useState<AlbertFeedbackAvailability | null>(null);
  const [category, setCategory] = useState<AlbertFeedbackInput['category']>('bug');
  const [rating, setRating] = useState('none');
  const [content, setContent] = useState(() =>
    typeof state?.albertFeedbackContent === 'string' ? state.albertFeedbackContent : '',
  );
  const [files, setFiles] = useState<File[]>([]);
  const [contentError, setContentError] = useState<'empty' | 'too-long' | null>(null);
  const [imageError, setImageError] = useState(false);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const lastAttempt = useRef<{ input: AlbertFeedbackInput; files: File[] } | null>(null);
  const textField = useRef<HTMLTextAreaElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    const pending = window.electronAPI?.getAlbertFeedbackAvailability?.();
    if (!pending) setAvailability('sign-in');
    else void pending.then(
      (status) => { if (active) setAvailability(status); },
      () => { if (active) setAvailability('sign-in'); },
    );
    return () => { active = false; };
  }, [availabilityRevision]);

  function pickImages(input: HTMLInputElement) {
    const selected = Array.from(input.files ?? []);
    input.value = '';
    if (files.length + selected.length > ALBERT_FEEDBACK_MAX_IMAGES || selected.some((file) =>
      !imageTypes.includes(file.type) || file.size < 1 || file.size > ALBERT_FEEDBACK_MAX_IMAGE_BYTES
    )) {
      setImageError(true);
      return;
    }
    setImageError(false);
    setContentError(null);
    setFiles([...files, ...selected]);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || availability !== 'ready') return;
    const text = content.trim();
    const invalid = !text && files.length === 0 ? 'empty'
      : Array.from(text).length > ALBERT_FEEDBACK_MAX_CONTENT ? 'too-long' : null;
    setContentError(invalid);
    if (invalid) {
      textField.current?.focus();
      return;
    }
    submitting.current = true;
    setBusy(true);
    setSent(false);
    try {
      const score = rating === 'none' ? undefined : Number(rating);
      const previous = lastAttempt.current;
      const input = previous && previous.input.category === category && previous.input.content === text &&
        previous.input.rating === score && previous.files.length === files.length &&
        previous.files.every((file, index) => file === files[index])
        ? previous.input
        : {
            idempotencyKey: crypto.getRandomValues(new Uint32Array(4)).join('-'),
            category,
            content: text,
            rating: score,
            images: await Promise.all(files.map(async (file) => new Uint8Array(await file.arrayBuffer()))),
          };
      lastAttempt.current = { input, files };
      const result = await window.electronAPI.submitAlbertFeedback(input);
      if (result.ok) {
        lastAttempt.current = null;
        setContent('');
        setFiles([]);
        setRating('none');
        setImageError(false);
        setSent(true);
      } else if (result.reason === 'sign-in') {
        setAvailability('sign-in');
      } else {
        toast.error(result.reason === 'invalid' ? t('albertFeedback.invalidSubmission')
          : result.reason === 'rate-limited' ? t('albertFeedback.rateLimited') : t('albertFeedback.failed'));
      }
    } catch {
      toast.error(t('albertFeedback.failed'));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const categoryLabels = {
    bug: t('albertFeedback.categories.bug'),
    feature: t('albertFeedback.categories.feature'),
    experience: t('albertFeedback.categories.experience'),
    other: t('albertFeedback.categories.other'),
  };

  return (
    <div className="relative flex h-full w-full flex-col bg-content-area">
      <InvisibleWindowDragStrip />
      <header className="flex shrink-0 items-center px-6 pb-3 pt-8">
        <h1 className="text-15 font-medium text-foreground">{t('albertFeedback.title')}</h1>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
        <div className="mx-auto w-full max-w-xl py-6">
          {availability === null ? (
            <div role="status" aria-label={t('albertFeedback.loading')}>
              <Spinner size={16} />
            </div>
          ) : availability === 'sign-in' ? (
            <div className="flex flex-col items-start gap-3">
              <p className="text-13 text-sidebar-muted">{t('albertFeedback.signInRequired')}</p>
              <Button type="button" onClick={() => void signIn().then(() => setAvailabilityRevision((value) => value + 1))}>{t('settings.userProfile.local.signIn')}</Button>
            </div>
          ) : (
            <form data-testid="albert-feedback-form" className="flex flex-col gap-5" noValidate onSubmit={submit}>
              <p className="text-13 leading-relaxed text-sidebar-muted">{t('albertFeedback.destination')}</p>
              <div className="grid grid-cols-2 gap-4">
                <FormField label={t('albertFeedback.category')}>
                  {(control) => (
                    <Select {...control} label={t('albertFeedback.category')} width="full" value={category}
                      options={ALBERT_FEEDBACK_CATEGORIES.map((value) => ({ value, label: categoryLabels[value] }))}
                      onValueChange={(value) => setCategory(value as AlbertFeedbackInput['category'])} disabled={busy} />
                  )}
                </FormField>
                <FormField label={t('albertFeedback.rating')}>
                  {(control) => (
                    <Select {...control} label={t('albertFeedback.rating')} width="full" value={rating}
                      options={[
                        { value: 'none', label: t('albertFeedback.noRating') },
                        ...[1, 2, 3, 4, 5].map((score) => ({ value: String(score), label: String(score) })),
                      ]} onValueChange={setRating} disabled={busy} />
                  )}
                </FormField>
              </div>
              <FormField label={t('albertFeedback.content')} reserveFeedback
                error={contentError === 'empty' ? t('albertFeedback.contentRequired') : contentError === 'too-long'
                  ? t('albertFeedback.contentTooLong', { limit: ALBERT_FEEDBACK_MAX_CONTENT }) : undefined}>
                {(control) => (
                  <Textarea {...control} textareaRef={textField} value={content} rows={6} disabled={busy}
                    maxLength={ALBERT_FEEDBACK_MAX_CONTENT * 2} onChange={(value) => {
                      setContent(value);
                      setContentError(null);
                      setSent(false);
                    }} />
                )}
              </FormField>
              <div className="flex flex-col gap-2">
                <input type="file" ref={imageInput} className="hidden" accept={imageTypes.join(',')} multiple
                  aria-label={t('albertFeedback.addImages')} disabled={busy} onChange={(event) => pickImages(event.currentTarget)} />
                <Button type="button" variant="secondary" className="self-start" disabled={busy || files.length >= ALBERT_FEEDBACK_MAX_IMAGES}
                  onClick={() => imageInput.current?.click()}>
                  <Paperclip size={14} aria-hidden="true" />{t('albertFeedback.addImages')}
                </Button>
                <p className="text-12 text-sidebar-muted">
                  {t('albertFeedback.imageLimits', {
                    maxImages: ALBERT_FEEDBACK_MAX_IMAGES,
                    size: ALBERT_FEEDBACK_MAX_IMAGE_BYTES / (1024 ** 2),
                  })}
                </p>
                {imageError && <p role="alert" className="text-12 text-[var(--error-fg)]">{t('albertFeedback.invalidImages')}</p>}
                {files.length > 0 && (
                  <ul className="flex flex-col gap-1">
                    {files.map((file, index) => {
                      const removeLabel = t('albertFeedback.removeImage', { name: file.name });
                      return (
                        <li key={`${file.name}-${index}`} className="flex items-center gap-2 text-13 text-foreground">
                          <span className="truncate">{file.name}</span>
                          <Tip text={removeLabel}>
                            <Button type="button" variant="secondary" tone="quiet" size="sm" className="w-7 px-0"
                              disabled={busy} aria-label={removeLabel}
                              onClick={() => {
                                setFiles(files.filter((_, fileIndex) => fileIndex !== index));
                                setImageError(false);
                              }}>
                              <X size={14} aria-hidden="true" />
                            </Button>
                          </Tip>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Button type="submit" variant="cta" size="lg" loading={busy}>{t('albertFeedback.submit')}</Button>
                <p role="status" className="text-13 text-foreground">{sent ? t('albertFeedback.sent') : null}</p>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
