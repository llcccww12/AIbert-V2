import { useTranslation } from 'react-i18next';
import { Spinner } from '@/components/ui/spinner';
import type { MakeDependencyProgress } from '../../../shared/aibertMakeDoctor';

export function AIbertMakeDependencyProgress({
  progress,
  running,
  cacheOnly = false,
}: {
  progress?: MakeDependencyProgress;
  running: boolean;
  cacheOnly?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-1 text-12 text-[var(--text-secondary)]" aria-live="polite">
      {running && (
        <div className="flex items-center gap-2">
          <Spinner size={14} />
          <span>
            {t(
              cacheOnly
                ? 'aibertMake.source.phase.caching'
                : 'aibertMake.code.dependencyActivity.' +
                    (progress?.activity ?? (progress ? 'packages' : 'starting')),
            )}
          </span>
        </div>
      )}
      {progress?.resolved !== undefined && (
        <p>
          {t(cacheOnly ? 'aibertMake.source.cacheProgress' : 'aibertMake.code.dependencyProgress', {
            ...progress,
          })}
        </p>
      )}
    </div>
  );
}
