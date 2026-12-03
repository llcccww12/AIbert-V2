/**
 * 群聊唯一的「邀请」入口：群头和群设置里是同一个下拉菜单，每位成员看到的都一样。
 * 「邀请朋友」生成链接（ChatInviteDialog），群主／管理员及群设置允许的成员能用，其他人看到灰色原因；
 * 「邀请伙伴」在同一个菜单里展开自己的伙伴，搜索 + 虚拟列表，上万位也只渲染看得见的
 * 几行，点一下直接加入。能用哪几项跟着服务端：链接看 `canInvite`，带自己的伙伴所有已
 * 加入成员都可以（bot-group-chat.md §5）。
 */
import { Suspense, lazy, useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Bot, Check, ChevronDown, ChevronLeft, ChevronRight, Link2, Plus, UserPlus, Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/ui/search-input';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { menuSkipAttrs } from '@/components/ui/menu-row';
import { Spinner } from '@/components/ui/spinner';
import { ChromeIconButton } from '@/components/title-bar/ChromeIconButton';
import { WINDOW_NO_DRAG_STYLE } from '@/components/layout/windowDrag';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import type { BotGroupSummary } from '../../../shared/botGroupChat';
import { BotAvatar } from './BotAvatar';
import { ChatInviteDialog } from './ChatInviteDialog';
import { chatErrorKey } from './chatError';
import { refreshBotGroups } from './botGroupStore';
import { useBotProfiles } from './botStore';

const key = (name: string) => `bots.groupChat.server.settings.${name}`;
// Only opened when the account has no teammate yet, so it loads on demand.
const BotRosterView = lazy(() => import('./BotRosterView').then(module => ({ default: module.BotRosterView })));
const api = () => window.electronAPI.maker.chatServer;
/** A search field appears once the list no longer fits at a glance. */
const SEARCH_FROM = 7;
const ROW_HEIGHT = 32;

type OwnedBot = { actorId: string; botId?: string; name: string };
type OwnedBots = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; bots: OwnedBot[] };

export function ChatGroupInviteMenu({ group, variant, consumeAutoOpen }: {
  group: Pick<BotGroupSummary, 'id' | 'members' | 'canInvite' | 'projectChatTextOnly' | 'supportsProjectInvitations'>;
  /** `pill` in the settings hero, `icon` in the group header. */
  variant: 'pill' | 'icon';
  /** Consume the new-group entry request once this header menu is mounted. */
  consumeAutoOpen?: () => boolean;
}) {
  const { t } = useTranslation();
  const profiles = useBotProfiles();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'root' | 'bots' | 'employees'>('root');
  const [query, setQuery] = useState('');
  const [owned, setOwned] = useState<OwnedBots>({ status: 'loading' });
  const [dialog, setDialog] = useState<'link' | 'create' | null>(null);
  const adding = useRef(false);
  const [addedIds, setAddedIds] = useState<ReadonlySet<string>>(() => new Set());
  const canListEmployees = group.supportsProjectInvitations === true && group.canInvite === true;
  const showBots = group.projectChatTextOnly !== true || group.supportsProjectInvitations === true;
  const botsLabel = t(key(group.supportsProjectInvitations ? 'inviteAIPartners' : 'inviteBotsItem'));
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const didAutoOpen = useRef(false);
  useEffect(() => {
    if (didAutoOpen.current || !consumeAutoOpen?.()) return;
    didAutoOpen.current = true;
    setOpen(true);
  }, [consumeAutoOpen]);

  // Read the account's teammates each time the menu opens; they change outside this group.
  useEffect(() => {
    if (!open || view !== 'bots' || !showBots) return;
    let stale = false;
    const generation = getDataOwnerGeneration();
    setOwned({ status: 'loading' });
    void api().ownedBots().then(result => {
      if (!stale && isDataOwnerGenerationCurrent(generation)) setOwned(result.ok ? { status: 'ready', bots: result.bots } : { status: 'failed' });
    }).catch(() => { if (!stale) setOwned({ status: 'failed' }); });
    return () => { stale = true; };
  }, [open, view, group.id, showBots]);

  const addable = useMemo(() => owned.status === 'ready'
    ? owned.bots.filter(bot => addedIds.has(bot.actorId) || !group.members.some(member => member.actorId === bot.actorId)) : [], [owned, group.members, addedIds]);
  const needle = query.trim().toLocaleLowerCase();
  const shown = useMemo(() => needle ? addable.filter(bot => bot.name.toLocaleLowerCase().includes(needle)) : addable, [addable, needle]);
  const profileById = useMemo(() => new Map(profiles.map(profile => [profile.id, profile])), [profiles]);

  const reset = () => { setView('root'); setQuery(''); };
  async function add(invitee: OwnedBot, kind: 'employee' | 'bot') {
    if (adding.current || addedIds.has(invitee.actorId)) return;
    adding.current = true;
    const generation = getDataOwnerGeneration();
    try {
      const result = await api().manage({
        groupId: group.id,
        action: { type: 'member', actorId: invitee.actorId, action: kind === 'employee' ? 'addEmployee' : 'invite' },
      });
      if (!isDataOwnerGenerationCurrent(generation)) return;
      if (!result.ok) { toast.error(t(chatErrorKey(result.errorCode))); return; }
      setAddedIds(previous => new Set([...previous, invitee.actorId]));
      refreshBotGroups();
      toast.success(t(key(kind === 'employee' ? 'inviteEmployeeAdded' : 'inviteBotsAdded'), { name: invitee.name }));
    } catch {
      if (isDataOwnerGenerationCurrent(generation)) toast.error(t(chatErrorKey('REQUEST_FAILED')));
    } finally { adding.current = false; }
  }
  // Typing stays in the search field: the menu's typeahead would move focus to a row.
  function searchKeys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      list.current?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')?.focus();
    }
    event.stopPropagation();
  }

  const label = t(key('inviteEntry'));
  const triggerButton = variant === 'pill'
    ? <Button ref={trigger} variant="secondary" size="sm" compact data-testid="chat-group-invite" className="ml-auto gap-1.5 pl-2.5 pr-2 data-[state=open]:[--button-face-border:var(--focus-ring-soft)]">
      <UserPlus size={14} aria-hidden />{label}<ChevronDown size={14} aria-hidden className="text-[var(--text-tertiary)]" />
    </Button>
    : <ChromeIconButton ref={trigger} aria-label={label} data-testid="chat-group-invite" style={WINDOW_NO_DRAG_STYLE}
      className="shrink-0 data-[state=open]:[--button-face-bg:var(--surface-hover)] data-[state=open]:text-[var(--text-primary)]">
      <UserPlus size={15} aria-hidden />
    </ChromeIconButton>;

  return <>
    <DropdownMenu open={open} onOpenChange={next => {
      setOpen(next);
      if (!next) {
        reset();
        setAddedIds(new Set());
      }
    }}>
      <DropdownMenuTrigger asChild>{triggerButton}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="w-72 p-1.5" data-testid="chat-group-invite-menu"
        onEscapeKeyDown={event => {
          if (event.isComposing || event.keyCode === 229) event.preventDefault();
          else if (view !== 'root') { event.preventDefault(); reset(); }
        }}
        onCloseAutoFocus={event => { if (dialog) event.preventDefault(); }}>
        <div key={view} className="animate-fade-in">
          {view === 'root' ? <>
            {canListEmployees && <DropdownMenuItem className="items-start gap-2.5"
              onSelect={event => { event.preventDefault(); setView('employees'); }}>
              <Users size={16} aria-hidden className="mt-0.5 shrink-0 text-[var(--text-secondary)]" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span>{t(key('inviteEmployees'))}</span>
                <span className="text-12 font-normal leading-[1.42] text-[var(--text-secondary)]">{t(key('inviteEmployeesHint'))}</span>
              </span>
              <ChevronRight size={14} aria-hidden className="shrink-0 self-center text-[var(--text-tertiary)]" />
            </DropdownMenuItem>}
            <DropdownMenuItem disabled={!group.canInvite} onSelect={() => setDialog('link')}
              className={cn('items-start gap-2.5', !group.canInvite && 'text-[var(--text-tertiary)] data-[disabled]:opacity-100')}>
              <Link2 size={16} aria-hidden className={cn('mt-0.5 shrink-0', group.canInvite ? 'text-[var(--text-secondary)]' : 'text-[var(--text-tertiary)]')} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span>{t(key(group.supportsProjectInvitations ? 'inviteByLink' : 'inviteFriendsItem'))}</span>
                <span className={cn('text-12 font-normal leading-[1.42] [text-wrap:pretty]', group.canInvite ? 'text-[var(--text-secondary)]' : 'text-[var(--text-tertiary)]')}>
                  {t(key(group.canInvite ? 'inviteFriendsItemHint' : 'inviteFriendsLocked'))}</span>
              </span>
            </DropdownMenuItem>
            {showBots && <DropdownMenuItem className="items-start gap-2.5" onSelect={event => { event.preventDefault(); setView('bots'); }}>
              <Bot size={16} aria-hidden className="mt-0.5 shrink-0 text-[var(--text-secondary)]" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span>{botsLabel}</span>
                <span className="text-12 font-normal leading-[1.42] text-[var(--text-secondary)] [text-wrap:pretty]">{t(key('inviteBotsItemHint'))}</span>
              </span>
              <ChevronRight size={14} aria-hidden className="shrink-0 self-center text-[var(--text-tertiary)]" />
            </DropdownMenuItem>}
          </> : <>
            <DropdownMenuItem className="gap-2.5 font-medium" onSelect={event => { event.preventDefault(); reset(); }}>
              <ChevronLeft size={16} aria-hidden className="shrink-0 text-[var(--text-secondary)]" />
              {view === 'employees' ? t(key('inviteEmployees')) : botsLabel}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {view === 'employees' && canListEmployees ? (
              <InviteEmployeePage groupId={group.id} listRef={list} searchKeys={searchKeys} addedIds={addedIds} onAdd={employee => void add(employee, 'employee')} />
            ) : view === 'bots' && <>
              {owned.status === 'loading' && <div className="flex justify-center py-3 text-[var(--text-tertiary)]" role="status"><Spinner size={16} /></div>}
              {owned.status === 'failed' && <p role="alert" className="px-2 py-2 text-13 leading-[1.54] text-[var(--text-secondary)]">{t(chatErrorKey('REQUEST_FAILED'))}</p>}
              {owned.status === 'ready' && (owned.bots.length === 0 ? <>
                <DropdownMenuLabel className="text-13">{t(key('noTeammates'))}</DropdownMenuLabel>
                <DropdownMenuItem className="gap-2.5" onSelect={() => setDialog('create')}>
                  <Plus size={16} aria-hidden className="shrink-0 text-[var(--text-secondary)]" />{t(key('createTeammate'))}
                </DropdownMenuItem>
              </> : addable.length === 0
                ? <p className="px-2 py-2 text-13 leading-[1.54] text-[var(--text-secondary)]">{t(key('inviteBotsAllIn'))}</p>
                : <>
                  {addable.length >= SEARCH_FROM && <div {...menuSkipAttrs} className="mx-0.5 mb-1.5 mt-0.5">
                    <SearchInput surface="panel" autoFocus value={query} onChange={setQuery} placeholder={t(key('searchTeammates'))} aria-label={t(key('searchTeammates'))}
                      onKeyDown={searchKeys} />
                  </div>}
                  {shown.length === 0
                    ? <p className="px-2 py-2 text-13 leading-[1.54] text-[var(--text-secondary)] [overflow-wrap:anywhere]">{t(key('inviteBotsNoMatch'), { query: query.trim() })}</p>
                    : <InviteBotList listRef={list} bots={shown} addedIds={addedIds} avatarFor={bot => profileById.get(bot.botId ?? '')} onAdd={bot => void add(bot, 'bot')} />}
                  {addable.length >= SEARCH_FROM && !needle && <div className="mt-1 border-t border-[var(--cmd-palette-border)] px-2 pb-0.5 pt-1.5 text-12 leading-[1.33] tabular-nums text-[var(--text-tertiary)]">
                    {t(key('inviteBotsCount'), { count: addable.length })}</div>}
                </>)}
            </>}
          </>}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
    {dialog === 'link' && <ChatInviteDialog groupId={group.id} members={group.members} onClose={() => { setDialog(null); trigger.current?.focus(); }} />}
    {dialog === 'create' && <Suspense fallback={null}><BotRosterView restoreFocus={() => trigger.current?.focus()} onClose={() => setDialog(null)} /></Suspense>}
  </>;
}

function InviteEmployeePage({ groupId, listRef, searchKeys, addedIds, onAdd }: {
  groupId: string;
  listRef: RefObject<HTMLDivElement | null>;
  searchKeys: (event: KeyboardEvent<HTMLInputElement>) => void;
  addedIds: ReadonlySet<string>;
  onAdd: (employee: OwnedBot) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [cursors, setCursors] = useState<string[]>([]);
  const [state, setState] = useState<OwnedBots & { nextCursor?: string }>({ status: 'loading' });
  const [retry, setRetry] = useState(0);
  const cursor = cursors.at(-1);
  useEffect(() => {
    const owner = getDataOwnerGeneration();
    let active = true;
    const update = (value: typeof state) => {
      if (active && isDataOwnerGenerationCurrent(owner)) setState(value);
    };
    setState({ status: 'loading' });
    const timer = setTimeout(async () => {
      try {
        const response = await api().projectInviteCandidates?.({ groupId, query: query.trim(), cursor });
        update(response?.ok ? {
          status: 'ready', bots: response.employees.map(employee => ({ actorId: employee.id, name: employee.name })),
          nextCursor: response.nextCursor,
        } : { status: 'failed' });
      } catch {
        update({ status: 'failed' });
      }
    }, query ? 220 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [groupId, query, cursor, retry]);

  return <>
    <div {...menuSkipAttrs} className="mx-0.5 mb-1.5 mt-0.5">
      <SearchInput surface="panel" autoFocus value={query}
        maxLength={120}
        onChange={value => { setQuery(value.slice(0, 120)); setCursors([]); }}
        placeholder={t(key('searchEmployees'))} aria-label={t(key('searchEmployees'))} onKeyDown={searchKeys} />
    </div>
    {state.status === 'loading' && <div className="flex justify-center py-3" role="status"><Spinner size={16} /></div>}
    {state.status === 'failed' && <>
      <p role="alert" className="px-2 py-2 text-13 text-[var(--text-secondary)]">{t(chatErrorKey('REQUEST_FAILED'))}</p>
      <DropdownMenuItem onSelect={event => {
        event.preventDefault();
        setState({ status: 'loading' });
        setRetry(value => value + 1);
      }}>{t('commonUi.retry')}</DropdownMenuItem>
    </>}
    {state.status === 'ready' && (state.bots.length
      ? <InviteBotList listRef={listRef} bots={state.bots} onAdd={onAdd} addedIds={addedIds} showAccountId />
      : <p className="px-2 py-2 text-13 text-[var(--text-secondary)]">{t(key('inviteEmployeesEmpty'))}</p>)}
    {(cursor || state.nextCursor) && <>
      <DropdownMenuSeparator />
      <div className="grid grid-cols-2 gap-1">
        <DropdownMenuItem className="justify-center text-12" disabled={!cursor || state.status === 'loading'} onSelect={event => {
          event.preventDefault();
          setState({ status: 'loading' });
          setCursors(previous => previous.slice(0, -1));
        }}>{t(key('invitePreviousPage'))}</DropdownMenuItem>
        <DropdownMenuItem className="justify-center text-12" disabled={!state.nextCursor} onSelect={event => {
          event.preventDefault();
          const next = state.nextCursor;
          if (!next) return;
          setState({ status: 'loading' });
          setCursors(previous => [...previous, next]);
        }}>{t(key('inviteNextPage'))}</DropdownMenuItem>
      </div>
    </>}
  </>;
}

/** Only the rows in view are mounted, so ten thousand teammates scroll like ten. */
function InviteBotList({ bots, avatarFor, onAdd, listRef, addedIds, showAccountId = false }: {
  bots: readonly OwnedBot[];
  avatarFor?: (bot: OwnedBot) => { name: string; avatar?: string | null; avatarColor?: string | null; avatarUrl?: string | null } | undefined;
  onAdd: (bot: OwnedBot) => void;
  addedIds: ReadonlySet<string>;
  showAccountId?: boolean;
  listRef: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation();
  const virtualizer = useVirtualizer({
    count: bots.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
    getItemKey: index => bots[index].actorId,
    initialRect: { width: 276, height: 296 },
  });
  return <div ref={listRef} className="max-h-[296px] overflow-y-auto overscroll-contain" data-testid="chat-group-invite-bots">
    <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
      {virtualizer.getVirtualItems().map(item => {
        const bot = bots[item.index];
        const profile = avatarFor?.(bot);
        const added = addedIds.has(bot.actorId);
        return <DropdownMenuItem key={item.key} className="absolute left-0 top-0 w-full gap-2.5" style={{ transform: `translateY(${item.start}px)` }}
          title={showAccountId ? bot.actorId : undefined} disabled={added}
          onSelect={event => { event.preventDefault(); onAdd(bot); }}>
          <BotAvatar bot={{ name: bot.name, avatar: profile?.avatar, avatarColor: profile?.avatarColor, avatarUrl: profile?.avatarUrl }} size="xs" />
          <span className="min-w-0 flex-1 truncate">{bot.name}</span>
          {showAccountId && <span className="shrink-0 font-mono text-11 text-[var(--text-tertiary)]">…{bot.actorId.slice(-8)}</span>}
          {added && <><Check size={14} aria-hidden /><span className="sr-only">{t(key('inviteAdded'))}</span></>}
        </DropdownMenuItem>;
      })}
    </div>
  </div>;
}
