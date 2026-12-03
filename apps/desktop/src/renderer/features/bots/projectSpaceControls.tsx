import { RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Tip } from '@/components/ui/tooltip';

export type ProjectSpaceNavigation = {
  back?: () => void;
  dirty: boolean;
  busy: boolean;
};

export function ProjectSpaceRefresh({ disabled, loading, onClick }: {
  disabled: boolean;
  loading: boolean;
  onClick(): void;
}) {
  const { t } = useTranslation();
  const label = t('bots.groupChat.workspace.refresh');
  return <Tip text={label}>
    <Button variant="secondary" size="md" className="aspect-square px-0" aria-label={label}
      disabled={disabled} loading={loading} onClick={onClick}>
      <RefreshCw size={14} aria-hidden />
    </Button>
  </Tip>;
}
