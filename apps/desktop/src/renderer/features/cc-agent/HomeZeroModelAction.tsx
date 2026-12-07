import { Button } from '@/components/ui/button';
import { ChevronRight } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/utils';
import { useProductSignIn } from '@/hooks/useProductSignIn';

/** 首页零模型引导沿用当前账号的模型配置入口。 */
export function HomeZeroModelAction({
  authMode,
  narrow,
}: {
  authMode: 'signed-out' | 'local' | 'cloud' | 'private';
  narrow: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const signInToProduct = useProductSignIn();
  const cloud = authMode === 'cloud';
  const privateAccount = authMode === 'private';

  return (
    <div data-testid="home-zero-model" className="mt-4 w-full">
      <div
        className={cn(
          'flex w-full items-center gap-4 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] px-4 py-4',
          narrow && 'flex-col items-stretch',
        )}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="text-15 font-medium leading-snug text-[var(--text-primary)]">
            {t(privateAccount
              ? 'onboarding.connectProvider.desc'
              : cloud ? 'onboarding.homeZeroModel.cloudTitle' : 'onboarding.homeZeroModel.title')}
          </p>
          {!privateAccount && (
            <p className="text-13 leading-relaxed text-[var(--text-secondary)]">
              {t(cloud ? 'onboarding.homeZeroModel.cloudDesc' : 'onboarding.homeZeroModel.desc')}
            </p>
          )}
        </div>
        <Button
          variant="cta"
          size="lg"
          compact
          type="button"
          data-testid="home-zero-model-cta"
          onClick={() => {
            if (privateAccount) {
              navigate('/settings?tab=providers');
              return;
            }
            if (cloud) {
              navigate('/settings?tab=providers&connect=xd');
              return;
            }
            void signInToProduct();
          }}
          className={cn(narrow && 'self-end')}
        >
          {t(privateAccount
            ? 'newChat.modelSelector.source.connect'
            : cloud ? 'onboarding.homeZeroModel.cloudCta' : 'onboarding.homeZeroModel.cta')}
        </Button>
      </div>
      {!privateAccount && (
        <button
          type="button"
          data-testid="home-zero-model-own-api"
          onClick={() => navigate('/settings?tab=providers&wizard=1')}
          className="mt-2 ml-2 inline-flex items-center gap-0.5 rounded-lg px-2 py-1 text-12 font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
        >
          {t('onboarding.homeZeroModel.ownApi')}
          <ChevronRight size={13} strokeWidth={2} />
        </button>
      )}
    </div>
  );
}
