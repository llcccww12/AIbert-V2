import { BRAND_NAME } from '@aibert/maker-shared/branding';
import { cn } from '@/lib/utils';
import homeMascot from '@/assets/mascot-home.webp';
import wordmark from '@/assets/login/galaxy-wordmark.png';

export function CosmicLockup({ className, testId, home }: { className?: string; testId?: string; home?: boolean }) {
  if (home) {
    return (
      <h1 data-testid={testId} className={cn('flex min-w-0 select-none items-end gap-3', className)}>
        <img src={homeMascot} alt="" draggable={false} className="mb-1 h-auto w-[3.1em] shrink-0" />
        <span
          role="img"
          aria-label={BRAND_NAME}
          className="aspect-[1024/192] w-[5.3em] bg-current"
          style={{ mask: `url(${wordmark}) center / contain no-repeat` }}
        />
      </h1>
    );
  }
  return (
    <h1 data-testid={testId} className={cn('cosmic-lockup select-none', className)}>
      <span className="sr-only">{BRAND_NAME}</span>
    </h1>
  );
}
