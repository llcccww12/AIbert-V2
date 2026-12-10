import { BRAND_NAME } from '@aibert/maker-shared/branding';
import { cn } from '@/lib/utils';

export function CosmicLockup({ className, testId }: { className?: string; testId?: string }) {
  return (
    <h1 data-testid={testId} className={cn('cosmic-lockup select-none', className)}>
      <span className="sr-only">{BRAND_NAME}</span>
    </h1>
  );
}
