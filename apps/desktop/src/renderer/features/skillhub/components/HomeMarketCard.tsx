import { ALBERT_DESKTOP_BRAND } from '@aibert/maker-shared/branding';
import { Download } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import type { MarketSkill } from '../hooks/useMarketList';
import { skillPublisherLabel } from '../lib/publisherLabel';
import { SkillIcon } from './SkillIcon';
import { SkillTagList } from './SkillTagList';
import { MarketInstallStatus, type MarketInstallStatusProps } from './MarketInstallStatus';

export function HomeMarketCard({ skill: s, onClick, onUpdate, updating }: MarketInstallStatusProps & {
  onClick: (skill: MarketSkill) => void;
}) {
  const { t } = useTranslation();
  const publisher = ALBERT_DESKTOP_BRAND && s.ownerType === 'system'
    ? s.publisherName?.trim() ?? ''
    : skillPublisherLabel(s);
  return (
    <div
      onClick={() => onClick(s)}
      className={cn(
        'group flex min-h-[100px] cursor-pointer flex-col gap-1.5 rounded-xl border-[0.5px] border-[var(--border-default)]',
        'bg-[var(--surface-elevated)] p-3 text-left',
        'transition-[background-color,border-color,transform] duration-150 ease-out',
        'hover:-translate-y-0.5 hover:border-[var(--text-tertiary)]',
        'active:translate-y-0 active:scale-[0.992]',
      )}
    >
      <div className="flex items-center gap-2">
        <SkillIcon url={s.icon} />
        <button
          type="button"
          onClick={(event) => { event.stopPropagation(); onClick(s); }}
          className="min-h-8 min-w-0 flex-1 truncate text-left text-sm font-medium text-[var(--msg-assistant-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        >
          {s.displayName || s.name}
        </button>
        <SkillTagList tags={s.tags} maxVisible={1} className="shrink-0" />
        <MarketInstallStatus skill={s} onUpdate={onUpdate} updating={updating} />
      </div>
      {s.description && (
        <p className="line-clamp-2 text-xs text-[var(--cmd-palette-item-meta)]">
          {s.description}
        </p>
      )}
      {(publisher || s.ownerType || !ALBERT_DESKTOP_BRAND) && (
        <div className="mt-auto flex flex-wrap items-center gap-2 text-11 text-[var(--cmd-palette-item-meta)]">
          {ALBERT_DESKTOP_BRAND && s.ownerType && (
            <Badge>{t(s.ownerType === 'system' ? 'settings.ghosts.market.publisherKind.enterprise' : 'settings.ghosts.market.publisherKind.personal')}</Badge>
          )}
          {publisher && <span className="min-w-0 truncate" title={publisher}>{publisher}</span>}
          {!ALBERT_DESKTOP_BRAND && <span className="inline-flex shrink-0 items-center gap-0.5">
            <Download size={11} aria-hidden="true" />
            {s.downloads}
          </span>}
        </div>
      )}
    </div>
  );
}
