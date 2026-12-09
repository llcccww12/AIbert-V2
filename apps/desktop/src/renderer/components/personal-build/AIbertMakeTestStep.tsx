import { useTranslation } from 'react-i18next';
import type { AIbertMakeTestState } from '../../../shared/aibertMakeSession';

/** Task and Settings display the same persisted startup step and failure location. */
export function AIbertMakeTestStep({ test }: { test?: AIbertMakeTestState }) {
  const { t } = useTranslation();
  const starting = test?.status === 'starting';
  if (!starting && !(test?.step && test.error)) return null;
  return (
    <p role="status" className="mt-2 text-12 text-[var(--text-secondary)]">
      {t(starting ? 'aibertMake.test.currentStep' : 'aibertMake.test.failedStep', {
        step: t('aibertMake.test.steps.' + (test?.step ?? 'waiting')),
      })}
    </p>
  );
}
