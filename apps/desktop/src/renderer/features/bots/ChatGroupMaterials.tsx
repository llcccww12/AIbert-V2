import { useCallback, useEffect, useId, useImperativeHandle, useRef, useState, useSyncExternalStore, type FormEvent, type Ref } from 'react';
import { ArrowLeft, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { MarkdownRenderer } from '@/components/chat/MarkdownRenderer';
import { Button } from '@/components/ui/button';
import { Collapse } from '@/components/ui/collapse';
import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { FormField } from '@/components/ui/form-field';
import { Input, Textarea } from '@/components/ui/input';
import { SettingsCard, SettingsNotice, SettingsRow } from '@/components/ui/settings-rows';
import { Spinner } from '@/components/ui/spinner';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import {
  PROJECT_MATERIAL_BODY_MAX_BYTES,
  PROJECT_MATERIAL_TITLE_MAX,
  type ChatServerApi,
  type ProjectDraftRange,
  type ProjectMaterial,
  type ProjectMaterialsResult,
} from '../../../shared/botGroupChat';
import { chatErrorKey } from './chatError';
import { ProjectSpaceRefresh, type ProjectSpaceNavigation } from './projectSpaceControls';

const groupMaterialsKey = (name: string) => `bots.groupChat.materials.${name}`;

type Action = Parameters<NonNullable<ChatServerApi['projectMaterials']>>[0]['action'];
type MaterialSummary = Pick<ProjectMaterial, 'id' | 'title'>;
type View = { kind: 'list' } | { kind: 'read'; material: ProjectMaterial }
  | { kind: 'edit'; title: string; body: string; original?: ProjectMaterial };
type Failure = { operation: Action['type']; code?: string };
const AUTHORIZATION_ERRORS = new Set(['PERMISSION_DENIED', 'FORBIDDEN', 'ROLE_REQUIRED', 'OWNER_REQUIRED', 'AUTH_REQUIRED', 'OWNER_CHANGED', 'NOT_MEMBER']);
// Material text comes from other members and can contain tracking image URLs.
const noExternalImage = () => null;

function failureKey({ code, operation }: Failure, copyKey: (name: string) => string) {
  if (code === 'REVISION_CONFLICT') return copyKey('conflict');
  if (code === 'DRAFT_RANGE_TOO_LARGE') return copyKey('rangeTooLarge');
  if (code === 'NO_MESSAGES') return 'bots.groupChat.timeline.emptyTitle';
  if (code && AUTHORIZATION_ERRORS.has(code)) return chatErrorKey(code === 'PERMISSION_DENIED' ? 'FORBIDDEN' : code);
  return copyKey(operation === 'create' || operation === 'update' ? 'saveError' : `${operation}Error`);
}

type MaterialsProps = {
  groupId: string;
  owner: boolean;
  allowRange?: boolean;
  context?: 'notes';
  navigationRef?: Ref<ProjectSpaceNavigation>;
};

const contextualCopy = new Set([
  'emptyOwner', 'empty', 'more', 'back', 'add', 'edit', 'remove', 'save', 'removeTitle', 'removeHint',
  'loading', 'listError', 'getError', 'saveError', 'deleteError', 'draftError', 'conflict',
]);

function localDateTime(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function initialRange() {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date((Math.floor(now.getTime() / 60_000) + 1) * 60_000);
  return { start: localDateTime(start), end: localDateTime(end) };
}

function draftRange(first: string, last: string): ProjectDraftRange | undefined {
  const from = new Date(first);
  const until = new Date(last);
  const duration = until.getTime() - from.getTime();
  if (!(duration > 0 && duration <= 30 * 86_400_000)) return;
  return { from: from.toISOString(), until: until.toISOString() };
}

export function ChatGroupMaterials(props: MaterialsProps) {
  const scope = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  return <GroupMaterialsPanel key={`${scope.dataOwnerId}:${scope.generation}:${props.groupId}`} {...props} />;
}

function GroupMaterialsPanel({ groupId, owner, allowRange, context, navigationRef }: MaterialsProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n?.resolvedLanguage ?? i18n?.language;
  const { confirm } = useConfirmDialog();
  const [materials, setMaterials] = useState<MaterialSummary[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string>();
  const [serverAllowsManage, setServerAllowsManage] = useState(false);
  const [view, setView] = useState<View>({ kind: 'list' });
  const [pending, setPending] = useState<Action['type'] | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [times, setTimes] = useState(initialRange);
  const [rangeOpen, setRangeOpen] = useState(false);
  const rangeId = useId();
  const notes = context === 'notes';
  const copyKey = (name: string) => notes && contextualCopy.has(name)
    ? `bots.groupChat.meetingNotes.${name}` : groupMaterialsKey(name);
  const range = allowRange ? draftRange(times.start, times.end) : undefined;
  const requesting = useRef(false);
  const mounted = useRef(false);
  const canManage = owner && serverAllowsManage;

  const run = useCallback(async (action: Action, accept: (result: Extract<ProjectMaterialsResult, { ok: true }>) => boolean) => {
    if (requesting.current || !mounted.current) return;
    requesting.current = true;
    setPending(action.type);
    setFailure(null);
    const account = getDataOwnerGeneration();
    const current = () => mounted.current && isDataOwnerGenerationCurrent(account);
    try {
      const result = await window.electronAPI.maker.chatServer.projectMaterials?.({ groupId, action });
      if (!current()) return;
      if (result?.ok && accept(result)) return;
      const code = result?.ok === false ? result.errorCode : undefined;
      if (code && (AUTHORIZATION_ERRORS.has(code) || (code === 'NOT_FOUND' && action.type === 'list'))) {
        setServerAllowsManage(false);
        if (code === 'AUTH_REQUIRED' || code === 'OWNER_CHANGED' || code === 'NOT_MEMBER'
          || action.type === 'list' || action.type === 'get') {
          setMaterials(null);
          setNextCursor(undefined);
          setView({ kind: 'list' });
        }
      }
      if (code === 'NOT_FOUND' && action.type === 'get') {
        setMaterials(previous => previous?.filter(item => item.id !== action.id) ?? null);
      }
      setFailure({ operation: action.type, code });
    } catch {
      if (current()) setFailure({ operation: action.type });
    } finally {
      requesting.current = false;
      if (current()) setPending(null);
    }
  }, [groupId]);

  const load = useCallback((before?: string) => run(before ? { type: 'list', before } : { type: 'list' }, result => {
    if (!result.materials) return false;
    const page = result.materials;
    setMaterials(previous => before && previous
      ? [...previous, ...page.filter(item => !previous.some(existing => existing.id === item.id))]
      : page);
    setNextCursor(result.nextCursor);
    setServerAllowsManage(result.canManage === true);
    return true;
  }), [run]);
  useEffect(() => {
    mounted.current = true;
    void load();
    return () => { mounted.current = false; };
  }, [load]);

  function read(id: string) {
    return run({ type: 'get', id }, result => {
      if (!result.material) return false;
      setView({ kind: 'read', material: result.material });
      return true;
    });
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (!canManage || view.kind !== 'edit' || !view.title.trim() || !view.body.trim() || bodyTooLong(view.body)) return;
    const { original, body } = view;
    const title = view.title.trim();
    if (Array.from(title).length > PROJECT_MATERIAL_TITLE_MAX) return;
    const action: Action = original
      ? { type: 'update', id: original.id, expectedRevision: original.revision, title, body }
      : { type: 'create', title, body };
    void run(action, result => {
      if (!result.material) return false;
      const { id, title } = result.material;
      setMaterials(list => [{ id, title }, ...(list ?? []).filter(item => item.id !== id)]);
      setView({ kind: 'read', material: result.material });
      return true;
    });
  }

  async function remove(material: ProjectMaterial) {
    if (!canManage || requesting.current) return;
    const account = getDataOwnerGeneration();
    if (!await confirm({ title: t(copyKey('removeTitle')), description: t(copyKey('removeHint')),
      confirmText: t(copyKey('remove')), cancelText: t('bots.cancel'), confirmVariant: 'destructive' })
      || !mounted.current || !isDataOwnerGenerationCurrent(account)) return;
    await run({ type: 'delete', id: material.id, expectedRevision: material.revision }, result => {
      if (!result.deleted) return false;
      setMaterials(list => list?.filter(item => item.id !== material.id) ?? null);
      setView({ kind: 'list' });
      return true;
    });
  }

  const showList = () => { setFailure(null); setView({ kind: 'list' }); };
  useImperativeHandle(navigationRef, () => ({
    back: view.kind !== 'list' ? showList : rangeOpen ? () => setRangeOpen(false) : undefined,
    dirty: view.kind === 'edit' && (view.title !== (view.original?.title ?? '') || view.body !== (view.original?.body ?? '')),
    busy: (view.kind !== 'list' || rangeOpen) && pending !== null,
  }));
  const edit = ({ title, body }: { title: string; body: string }, original?: ProjectMaterial) => {
    setFailure(null);
    setView({ kind: 'edit', title, body, original });
  };
  const draft = () => {
    if (allowRange && !range) return;
    void run({ type: 'draft', range }, result => {
      if (!result.draft) return false;
      setRangeOpen(false);
      const coverage = result.coverage;
      if (!coverage) {
        edit(result.draft);
        return true;
      }
      const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
      const source = t(groupMaterialsKey(coverage.selectedRange ? 'rangeCoverage' : 'latestCoverage'), {
        count: coverage.messageCount, from: date.format(new Date(coverage.first)), to: date.format(new Date(coverage.last)),
      });
      edit({ ...result.draft, body: `${result.draft.body}\n\n> ${source}` });
      return true;
    });
  };

  const notice = failure && <SettingsNotice tone="error"
    action={failure.operation === 'list' ? <Button size="sm" variant="secondary" disabled={pending !== null} onClick={() => void load()}>{t('commonUi.retry')}</Button> : undefined}>
    {t(failureKey(failure, copyKey))}
  </SettingsNotice>;

  if (view.kind === 'edit' && canManage) {
    const tooLong = bodyTooLong(view.body);
    const titleTooLong = Array.from(view.title.trim()).length > PROJECT_MATERIAL_TITLE_MAX;
    return <form className="flex flex-col gap-4" onSubmit={save}>
      {notice}
      <FormField label={t('bots.memory.titleLabel')} error={titleTooLong ? t('bots.memory.tooLong') : undefined}>{props => <Input {...props} autoFocus value={view.title}
        maxLength={PROJECT_MATERIAL_TITLE_MAX * 2} disabled={pending !== null} onChange={title => setView({ ...view, title })} />}</FormField>
      <FormField label={t('bots.memory.bodyLabel')} error={tooLong ? t('bots.memory.tooLong') : undefined}>{props => <Textarea {...props}
        rows={12} value={view.body} maxLength={PROJECT_MATERIAL_BODY_MAX_BYTES} disabled={pending !== null} onChange={body => setView({ ...view, body })} />}</FormField>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" size="md" disabled={pending !== null} onClick={() => {
          setFailure(null);
          if (view.original) setView({ kind: 'read', material: view.original }); else showList();
        }}>{t('bots.cancel')}</Button>
        <Button type="submit" variant="cta" size="md" disabled={titleTooLong || tooLong || !view.title.trim() || !view.body.trim()}
          loading={pending !== null}>{t(copyKey('save'))}</Button>
      </div>
    </form>;
  }

  if (view.kind === 'read') {
    const { material } = view;
    return <article className="flex min-w-0 flex-col gap-4">
      {notice}
      <div className="flex flex-wrap items-center gap-2">
        <Button autoFocus variant="secondary" tone="quiet" size="md" className="-ml-2" disabled={pending !== null} onClick={showList}>
          <ArrowLeft size={14} aria-hidden />{t(copyKey('back'))}
        </Button>
        {canManage && <div className="ml-auto flex flex-wrap gap-2">
          <Button variant="secondary" size="md" disabled={pending !== null} onClick={() => edit(material, material)}>{t(copyKey('edit'))}</Button>
          <Button variant="secondary" tone="danger" size="md" loading={pending === 'delete'} onClick={() => void remove(material)}>{t(copyKey('remove'))}</Button>
        </div>}
      </div>
      <h3 className="text-16 font-medium text-[var(--text-primary)] [overflow-wrap:anywhere]">{material.title}</h3>
      <div className="min-w-0 text-14 text-[var(--text-primary)] [overflow-wrap:anywhere]">
        <MarkdownRenderer content={material.body} workingDir="" allowPrivilegedLinks={false} resolveImageSrc={noExternalImage} />
      </div>
    </article>;
  }

  return <div className="flex min-w-0 flex-col gap-3">
    {notice}
    {(notes || canManage) && <div className="flex flex-wrap justify-end gap-2">
      {notes && <ProjectSpaceRefresh disabled={pending !== null} loading={materials !== null && pending === 'list'}
        onClick={() => void load()} />}
      {canManage && <>
        <Button variant="secondary" size="md" disabled={pending !== null}
          aria-expanded={allowRange ? rangeOpen : undefined} aria-controls={allowRange ? rangeId : undefined}
          loading={!allowRange && pending === 'draft'}
          onClick={allowRange ? () => setRangeOpen(open => !open) : draft}>{t(groupMaterialsKey('draft'))}</Button>
        <Button variant="cta" size="md" disabled={pending !== null} onClick={() => edit({ title: '', body: '' })}>
          <Plus size={14} aria-hidden />{t(copyKey('add'))}
        </Button>
      </>}
    </div>}
    {canManage && allowRange && <Collapse open={rangeOpen}>
      <form id={rangeId} className="flex flex-col gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface)] p-3"
        onSubmit={event => { event.preventDefault(); draft(); }}>
        <div className="grid gap-2 sm:grid-cols-2">
          <FormField label={t(groupMaterialsKey('rangeStart'))}>{props => <Input {...props} type="datetime-local" lang={locale} value={times.start}
            disabled={pending !== null} onChange={start => setTimes(previous => ({ ...previous, start }))} />}</FormField>
          <FormField label={t(groupMaterialsKey('rangeEnd'))} error={!range ? t(groupMaterialsKey('invalidRange')) : undefined}>{props =>
            <Input {...props} type="datetime-local" lang={locale} value={times.end}
              disabled={pending !== null} onChange={end => setTimes(previous => ({ ...previous, end }))} />}</FormField>
        </div>
        <div className="flex justify-end">
          <Button type="submit" variant="secondary" size="md" disabled={pending !== null || !range}
            loading={pending === 'draft'}>{t(groupMaterialsKey('generateDraft'))}</Button>
        </div>
      </form>
    </Collapse>}
    {((materials === null && pending === 'list') || (!notes && pending === 'get')) ? <div className="flex justify-center py-4" role="status">
      <Spinner size={16} /><span className="sr-only">{t(copyKey('loading'))}</span>
    </div> : null}
    {materials && (materials.length ? <SettingsCard>
      {materials.map(material => <SettingsRow key={material.id} title={material.title} chevron disabled={pending !== null}
        onClick={() => void read(material.id)} />)}
    </SettingsCard> : <SettingsNotice>{t(copyKey(canManage ? 'emptyOwner' : 'empty'))}</SettingsNotice>)}
    {materials && nextCursor && <div>
      <Button variant="secondary" size="sm" loading={pending === 'list'} disabled={pending !== null}
        onClick={() => void load(nextCursor)}>{t(copyKey('more'))}</Button>
    </div>}
  </div>;
}

function bodyTooLong(body: string) {
  return new TextEncoder().encode(body).length > PROJECT_MATERIAL_BODY_MAX_BYTES;
}
