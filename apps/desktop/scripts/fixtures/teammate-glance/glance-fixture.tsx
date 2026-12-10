import { DEFAULT_COMPANION_ID } from '@aibert/maker-shared/bot-template-preset';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { ConfirmDialog } from '../../../src/renderer/components/ui/confirm-dialog';
import { registerInboxCompletion } from '../../../src/renderer/features/cc-agent/sidebar/taskInboxActions';
import { AppFrame, forbid, mountPage, subscription } from '../../ui-page/harness';
import { PartnerSidebarEntry } from '../../../src/renderer/features/bots/PartnerSidebarEntry';
import { BotSessionContentHeaderRegistration } from '../../../src/renderer/features/bots/BotSessionContentHeader';

// Roster, device list and delegation hooks are replaced at build time (ui-page.mjs `stubs`); the
// header, 近况 popover, menus, toast, theme and translations are the production implementations.

function InboxActionFixture() {
  const [confirmation, setConfirmation] = useState(false);
  const restoreTarget = useRef<HTMLElement | null>(null);
  useEffect(() => registerInboxCompletion(async (task, onConfirmationNeeded) => {
    document.documentElement.dataset.completedTask = task.id;
    if (document.documentElement.dataset.requiresArchiveConfirmation === 'true') {
      onConfirmationNeeded();
      restoreTarget.current = document.activeElement as HTMLElement | null;
      setConfirmation(true);
    }
  }), []);
  return <ConfirmDialog open={confirmation} title="确认归档任务"
    onOpenChange={setConfirmation} onConfirm={() => {}}
    restoreFocusTarget={() => restoreTarget.current} />;
}

function FixtureSubject() {
  const { pathname } = useLocation();
  return <div className="min-h-0 flex-1 p-6" data-ui-page-subject data-fixture-route={pathname} />;
}

mountPage({
  route: '/bots/albert-qa',
  host: () => ({
    maker: { onBotWorkbenchChanged: subscription('workbench') },
    deviceLink: { invoke: forbid('deviceLink.invoke'), onRemotePush: subscription('remote') },
    openPath: forbid('openPath'),
  }),
  render: (ctx) => (
    <AppFrame sidebar={ctx.case === 'sidebar-workspace' && (
      <PartnerSidebarEntry bot={{ id: 'albert-qa', name: 'Albert', sessionId: 'chat-1' }} enabled>
        <div className="px-2 py-3">Albert</div>
      </PartnerSidebarEntry>
    )}>
      {ctx.case === 'inbox-actions' ? <InboxActionFixture /> : null}
      <BotSessionContentHeaderRegistration
        bot={ctx.case === 'new'
          ? { id: 'bot-new', name: '葫芦', sessionId: 'chat-new', canonicalChat: true }
          : { id: ctx.case === 'default' ? DEFAULT_COMPANION_ID : 'albert-qa', name: 'Albert', sessionId: 'chat-1', canonicalChat: true }}
      />
      <FixtureSubject />
    </AppFrame>
  ),
});
