import { lazy, Suspense, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { SidebarIconButton } from '@/components/sidebar/SidebarIconButton';
import type { BotChatIdentity } from './BotSessionContentHeader';

const PartnerActivity = lazy(() => import('./BotGlancePopover').then(module => ({ default: module.PartnerActivity })));
const WorkspaceDialog = lazy(() => import('./BotGlancePopover').then(module => ({ default: module.PartnerWorkspaceDialog })));

export function PartnerSidebarEntry({ bot, enabled, children }: {
  bot: BotChatIdentity;
  enabled: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const workspaceTrigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  if (!enabled) return children;

  return (
    <div>
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">{children}</div>
        <SidebarIconButton
          icon={open ? ChevronDown : ChevronRight}
          label={t('bots.glance.workspaceTitle', { name: bot.name })}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => setOpen(value => !value)}
        />
      </div>
      {open && (
        <div id={panelId} className="ml-3 border-l border-[var(--border-default)] pl-2">
          <Suspense fallback={<Spinner size={14} role="status" aria-label={t('ccAgent.common.loading')} />}>
            <PartnerActivity bot={bot} mode="sidebar" onClose={() => {}} onConfirmationNeeded={() => {}} />
            <Button ref={workspaceTrigger} size="sm" variant="secondary" tone="quiet" compact
              onClick={() => setWorkspaceOpen(true)}>{t('bots.glance.openWorkspace')}</Button>
            <WorkspaceDialog bot={bot} open={workspaceOpen} onOpenChange={setWorkspaceOpen}
              triggerRef={workspaceTrigger} refreshRemote={false} />
          </Suspense>
        </div>
      )}
    </div>
  );
}
