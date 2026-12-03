import * as Dialog from '@radix-ui/react-dialog';
import { useCallback, useEffect, useId, useImperativeHandle, useRef, useState, useSyncExternalStore, type FormEvent, type Ref } from 'react';
import { ArrowLeft, Calendar, Download, Ellipsis, FileText, Pencil, Plus, Trash2, Upload, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatBytes } from '@/components/chat/formatBytes';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { FormField } from '@/components/ui/form-field';
import { Input, Textarea } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { SettingsCard, SettingsDrawerScope, SettingsNotice, SettingsRow, SettingsRowIcon, SETTINGS_HINT } from '@/components/ui/settings-rows';
import { Spinner } from '@/components/ui/spinner';
import { Tip } from '@/components/ui/tooltip';
import { UnderlineTabs } from '@/components/ui/underline-tabs';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import {
  PROJECT_MATERIAL_TITLE_MAX,
  PROJECT_TASK_ASSIGNEE_FILTERS,
  PROJECT_TASK_DESCRIPTION_MAX_BYTES,
  PROJECT_TASK_STATUSES,
  type BotGroupDetail,
  type ProjectFile,
  type ProjectTask,
  type ProjectTaskAssigneeFilter,
  type ProjectTaskFields,
  type ProjectTaskStatus,
  type ProjectWorkspaceAction,
  type ProjectWorkspaceResult,
} from '../../../shared/botGroupChat';
import { toast } from '@/lib/toast';
import { BotAvatar } from './BotAvatar';
import { ProjectSpaceRefresh, type ProjectSpaceNavigation } from './projectSpaceControls';
import { ChatGroupMaterials } from './ChatGroupMaterials';
import { chatErrorKey } from './chatError';
import { botGroupMemberDisplayName } from './BotGroupTimelineModel';

const projectSpaceKey = (key: string) => `bots.groupChat.workspace.${key}`;
const tabs = ['tasks', 'files', 'notes'] as const;
const unassigned = 'unassigned';
const newTask: ProjectTaskFields = { title: '', description: '', assigneeId: null, status: 'todo', dueDate: '' };
type Collection = 'tasks' | 'files';
type Success = Extract<ProjectWorkspaceResult, { ok: true }>;

function workspaceError(code: string) {
  switch (code) {
    case 'REVISION_CONFLICT': return projectSpaceKey('conflict');
    case 'FILE_TOO_LARGE': return projectSpaceKey('fileTooLarge');
    case 'FILE_CHANGED': return projectSpaceKey('fileChanged');
    case 'INVALID_INPUT': return projectSpaceKey('invalid');
    case 'PERMISSION_DENIED': return chatErrorKey('FORBIDDEN');
    case 'FORBIDDEN': case 'AUTH_REQUIRED': case 'NOT_MEMBER': case 'OWNER_CHANGED': return chatErrorKey(code);
    default: return projectSpaceKey('requestFailed');
  }
}

export function GroupProjectSpace({ group, onClose }: { group: BotGroupDetail; onClose(): void }) {
  const scope = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  return <WorkspaceDialog key={`${scope.dataOwnerId}:${scope.generation}:${group.id}`} group={group} onClose={onClose} />;
}

function WorkspaceDialog({ group, onClose }: { group: BotGroupDetail; onClose(): void }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<(typeof tabs)[number]>('tasks');
  const [visited, setVisited] = useState<ReadonlySet<(typeof tabs)[number]>>(() => new Set(['tasks']));
  const id = useId();
  const me = group.members.find(member => member.isSelf);
  const tasksNavigation = useRef<ProjectSpaceNavigation>(null);
  const notesNavigation = useRef<ProjectSpaceNavigation>(null);
  const { confirm } = useConfirmDialog();
  const confirming = useRef(false);

  async function discardDrafts(leave: () => void) {
    if (confirming.current) return;
    confirming.current = true;
    const scope = getDataOwnerGeneration();
    try {
      if (await confirm({ title: t('projectSettings.discardHint'), confirmText: t('bots.memory.discard'),
        cancelText: t('projectSettings.keepEditing'), confirmVariant: 'destructive' })
        && isDataOwnerGenerationCurrent(scope)) leave();
    } finally {
      confirming.current = false;
    }
  }

  function close() {
    const panels = [tasksNavigation.current, notesNavigation.current];
    if (panels.some(panel => panel?.busy)) return;
    if (panels.some(panel => panel?.dirty)) void discardDrafts(onClose);
    else onClose();
  }

  function escape(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229) {
      event.preventDefault();
      return;
    }
    const navigation = tab === 'tasks' ? tasksNavigation.current : tab === 'notes' ? notesNavigation.current : null;
    if (!navigation?.back) return;
    event.preventDefault();
    if (navigation.busy) return;
    if (navigation.dirty) void discardDrafts(navigation.back);
    else navigation.back();
  }

  return <Dialog.Root open onOpenChange={open => { if (!open) close(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="modal-scrim fixed inset-0 z-modal" />
      <Dialog.Content onEscapeKeyDown={escape} onPointerDownOutside={event => event.preventDefault()}
        className="modal-panel fixed left-1/2 top-1/2 z-modal flex max-h-[min(680px,calc(100vh-32px))] min-h-[min(400px,calc(100vh-32px))] w-[min(960px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden outline-none">
        <header className="flex shrink-0 items-start justify-between gap-4 px-6 pb-3 pt-5">
          <div className="min-w-0">
            <Dialog.Title className="text-20 font-medium">{t(projectSpaceKey('title'))}</Dialog.Title>
            <Dialog.Description className="truncate text-13 text-[var(--text-secondary)]">{group.name}</Dialog.Description>
          </div>
          <Tip text={t('bots.close')}>
            <Dialog.Close asChild>
              <Button variant="secondary" tone="quiet" size="md" className="aspect-square px-0" aria-label={t('bots.close')}>
                <X size={16} aria-hidden />
              </Button>
            </Dialog.Close>
          </Tip>
        </header>
        <UnderlineTabs value={tab} onValueChange={value => {
          setTab(value);
          setVisited(previous => previous.has(value) ? previous : new Set([...previous, value]));
        }} aria-label={t(projectSpaceKey('title'))} className="mx-6 shrink-0"
          items={tabs.map(value => ({ value, label: t(projectSpaceKey(value)), id: `${id}-${value}`, 'aria-controls': `${id}-${value}-panel` }))} />
        {tabs.map(value => <div key={value} hidden={value !== tab} id={`${id}-${value}-panel`} role="tabpanel"
          aria-labelledby={`${id}-${value}`} className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          {visited.has(value) && <SettingsDrawerScope>
            {value === 'tasks' && <ProjectBoard group={group} navigationRef={tasksNavigation} />}
            {value === 'files' && <ProjectFiles group={group} />}
            {value === 'notes' && <ChatGroupMaterials groupId={group.id} owner={me?.role === 'owner' && !group.archived} allowRange context="notes" navigationRef={notesNavigation} />}
          </SettingsDrawerScope>}
        </div>)}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

function useWorkspaceItems<T extends ProjectTask | ProjectFile>(groupId: string, collection: Collection) {
  const [items, setItems] = useState<T[] | null>(null);
  const [access, setAccess] = useState<Pick<Success, 'canManage' | 'archived' | 'maxUploadBytes'>>({});
  const [nextCursor, setNextCursor] = useState<string>();
  const [pending, setPending] = useState<ProjectWorkspaceAction['type'] | null>(null);
  const [error, setError] = useState<string>();
  const inFlight = useRef(false);
  const mounted = useRef(false);

  const run = useCallback(async (action: ProjectWorkspaceAction, accept: (result: Success) => void) => {
    if (inFlight.current || !mounted.current) return;
    inFlight.current = true;
    const scope = getDataOwnerGeneration();
    const current = () => mounted.current && isDataOwnerGenerationCurrent(scope);
    setPending(action.type);
    setError(undefined);
    try {
      const result = await window.electronAPI.maker.chatServer.projectWorkspace?.({ groupId, action });
      if (!current()) return;
      if (result?.ok) accept(result);
      else {
        const code = result?.errorCode ?? 'REQUEST_FAILED';
        if (['NOT_MEMBER', 'AUTH_REQUIRED', 'OWNER_CHANGED', 'NOT_FOUND'].includes(code)
          || (action.type === collection && ['PERMISSION_DENIED', 'FORBIDDEN'].includes(code))) {
          setItems(null);
          setNextCursor(undefined);
          setAccess({});
        }
        setError(code);
      }
    } catch {
      if (current()) setError('REQUEST_FAILED');
    } finally {
      inFlight.current = false;
      if (current()) setPending(null);
    }
  }, [collection, groupId]);

  const load = useCallback((before?: string, assignee?: ProjectTaskAssigneeFilter) => run(
    collection === 'tasks' ? { type: collection, before, assignee } : { type: collection, before }, result => {
    const page = result[collection] as T[] | undefined;
    if (!page) { setError('REQUEST_FAILED'); return; }
    setItems(previous => {
      if (!before || !previous) return page;
      const loadedIds = new Set(previous.map(item => item.id));
      return [...previous, ...page.filter(item => !loadedIds.has(item.id))];
    });
    setAccess({ canManage: result.canManage, archived: result.archived, maxUploadBytes: result.maxUploadBytes });
    setNextCursor(result.nextCursor);
  }), [collection, run]);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => { mounted.current = false; };
  }, [load]);

  return { items, setItems, access, nextCursor, pending, error, run, load };
}

function WorkspaceFeedback({ pending, error, onRefresh }: { pending: boolean; error?: string; onRefresh(): void }) {
  const { t } = useTranslation();
  return <>
    {error && <SettingsNotice tone="error" action={<Button variant="secondary" size="sm" disabled={pending} onClick={onRefresh}>{t('commonUi.retry')}</Button>}>
      {t(workspaceError(error))}
    </SettingsNotice>}
    {pending && <div className="flex justify-center py-3" role="status">
      <Spinner size={16} /><span className="sr-only">{t(projectSpaceKey('loading'))}</span>
    </div>}
  </>;
}

function ProjectBoard({ group, navigationRef }: { group: BotGroupDetail; navigationRef: Ref<ProjectSpaceNavigation> }) {
  const { t, i18n } = useTranslation();
  const { confirm } = useConfirmDialog();
  const { items, setItems, access, nextCursor, pending, error, run, load } = useWorkspaceItems<ProjectTask>(group.id, 'tasks');
  const [filter, setFilter] = useState<ProjectTaskAssigneeFilter>('all');
  const [editing, setEditing] = useState<{ fields: ProjectTaskFields; original?: ProjectTask }>();
  const [selectedTaskId, setSelectedTaskId] = useState<string>();
  const selectedTask = items?.find(task => task.id === selectedTaskId);
  const people = group.members.flatMap(member => member.actorKind === 'human' && member.status === 'active' && member.actorId
    ? [{ member, value: member.actorId, label: member.isSelf ? t('bots.groupChat.server.settings.you') : botGroupMemberDisplayName(member) }] : []);
  const assignees = new Map(people.map(person => [person.value, person]));
  const me = group.members.find(member => member.isSelf)?.actorId;
  const canManage = access.canManage && !group.archived;
  const emptyAssignee = t(projectSpaceKey(unassigned));
  const locale = i18n?.resolvedLanguage ?? i18n?.language;
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
  const count = new Intl.NumberFormat(locale);
  const statusOptions = PROJECT_TASK_STATUSES.map(value => ({ value, label: t(projectSpaceKey(value)) }));
  const filtered = (items ?? []).filter(task => filter === 'all'
    || (filter === unassigned && task.assigneeId === null)
    || (filter === 'mine' && task.assigneeId === me));
  const invalidTitle = editing && Array.from(editing.fields.title.trim()).length > PROJECT_MATERIAL_TITLE_MAX;
  const invalidDescription = editing && new TextEncoder().encode(editing.fields.description).length > PROJECT_TASK_DESCRIPTION_MAX_BYTES;

  const initialFields = editing?.original ?? newTask;
  useImperativeHandle(navigationRef, () => ({
    back: editing || selectedTask ? () => { setEditing(undefined); setSelectedTaskId(undefined); } : undefined,
    dirty: !!editing && (editing.fields.title !== initialFields.title || editing.fields.description !== initialFields.description
      || editing.fields.assigneeId !== initialFields.assigneeId || editing.fields.status !== initialFields.status
      || editing.fields.dueDate !== initialFields.dueDate),
    busy: !!editing && (pending === 'createTask' || pending === 'editTask'),
  }));

  function receiveTask(result: Success, creating = false) {
    const task = result.task;
    if (!task) return;
    setItems(previous => creating ? [task, ...(previous ?? [])] : previous?.map(item => item.id === task.id ? task : item) ?? null);
    setEditing(undefined);
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (!editing || !canManage || invalidDescription || invalidTitle || !editing.fields.title.trim()) return;
    const { original, fields } = editing;
    const task = { ...fields, title: fields.title.trim() };
    void run(original ? { type: 'editTask', id: original.id, task, expectedRevision: original.revision } : { type: 'createTask', task },
      result => receiveTask(result, !original));
  }

  async function remove(task: ProjectTask) {
    if (!canManage || pending) return;
    if (!await confirm({ title: t(projectSpaceKey('deleteTask')), description: task.title, confirmText: t(projectSpaceKey('deleteTaskAction')),
      cancelText: t('bots.cancel'), confirmVariant: 'destructive' })) return;
    void run({ type: 'deleteTask', id: task.id, expectedRevision: task.revision }, () => {
      setItems(previous => previous?.filter(item => item.id !== task.id) ?? null);
      setSelectedTaskId(previous => previous === task.id ? undefined : previous);
    });
  }

  function assignment(task: ProjectTask) {
    const person = task.assigneeId ? assignees.get(task.assigneeId) : undefined;
    const assignee = task.assigneeId ? person?.label ?? t(projectSpaceKey('formerMember')) : emptyAssignee;
    const member = person?.member;
    const due = task.dueDate ? date.format(new Date(task.dueDate)) : undefined;
    return <div className={`flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 ${SETTINGS_HINT}`}>
      <div className="flex min-w-0 items-center gap-1.5">
        {member && <BotAvatar bot={{ name: botGroupMemberDisplayName(member), avatar: member.avatar,
          avatarColor: member.avatarColor, avatarUrl: member.avatarUrl }} size="xs" />}
        <span className="truncate" title={assignee}>{assignee}</span>
      </div>
      {due && <time className="inline-flex shrink-0 items-center gap-1 tabular-nums" dateTime={task.dueDate}
        aria-label={`${t(projectSpaceKey('dueDate'))} ${due}`}>
        <Calendar size={12} aria-hidden />{due}
      </time>}
    </div>;
  }

  function taskActions(task: ProjectTask) {
    const canMove = !access.archived && !group.archived && (canManage || (!!me && task.assigneeId === me));
    if (!canManage && !canMove) return null;
    return <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" tone="quiet" size="sm" className="aspect-square shrink-0 px-0"
          disabled={!!pending} aria-label={t('bots.list.moreActions', { name: task.title })}>
          <Ellipsis size={16} aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {canMove && <>
          <DropdownMenuLabel>{t(projectSpaceKey('status'))}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={task.status} onValueChange={status => {
            if (status !== task.status) void run({ type: 'moveTask', id: task.id, expectedRevision: task.revision, status: status as ProjectTaskStatus }, receiveTask);
          }}>
            {statusOptions.map(option => <DropdownMenuRadioItem key={option.value} value={option.value}>{option.label}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </>}
        {canManage && <>
          {canMove && <DropdownMenuSeparator />}
          <DropdownMenuItem onSelect={() => {
            const { title, description, assigneeId, status, dueDate } = task;
            setEditing({ original: task, fields: { title, description, assigneeId, status, dueDate } });
          }}><Pencil size={14} aria-hidden />{t(projectSpaceKey('edit'))}</DropdownMenuItem>
          <DropdownMenuItem variant="danger" onSelect={() => void remove(task)}>
            <Trash2 size={14} aria-hidden />{t(projectSpaceKey('remove'))}
          </DropdownMenuItem>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>;
  }


  const updateFields = (values: Partial<ProjectTaskFields>) => setEditing(previous => previous && ({ ...previous, fields: { ...previous.fields, ...values } }));
  const assigneeOptions = [{ value: unassigned, label: emptyAssignee }, ...people];
  if (editing?.fields.assigneeId && !assignees.has(editing.fields.assigneeId)) {
    assigneeOptions.push({ value: editing.fields.assigneeId, label: t(projectSpaceKey('formerMember')) });
  }

  return <div className="flex flex-col gap-3">
    <WorkspaceFeedback error={error} pending={items === null && pending === 'tasks'} onRefresh={() => void load(undefined, filter)} />
    {editing && canManage ? <form className="flex min-w-0 flex-col gap-3" onSubmit={save}>
      <h3 className="text-16 font-medium">{t(projectSpaceKey(editing.original ? 'editTask' : 'addTask'))}</h3>
      <FormField label={t(projectSpaceKey('taskTitle'))} error={invalidTitle ? t('bots.memory.tooLong') : undefined}>{props =>
        <Input {...props} autoFocus required disabled={!!pending} value={editing.fields.title} onChange={title => updateFields({ title })} />}
      </FormField>
      <FormField label={t(projectSpaceKey('description'))} error={invalidDescription ? t('bots.memory.tooLong') : undefined}>{props =>
        <Textarea {...props} rows={3} disabled={!!pending} value={editing.fields.description} onChange={description => updateFields({ description })} />}
      </FormField>
      <div className="grid gap-3 sm:grid-cols-3">
        <FormField label={t(projectSpaceKey('assignee'))}>{props =>
          <Select {...props} label={t(projectSpaceKey('assignee'))} width="full" disabled={!!pending}
            options={assigneeOptions} value={editing.fields.assigneeId ?? unassigned}
            onValueChange={value => updateFields({ assigneeId: value === unassigned ? null : value })} />}
        </FormField>
        <FormField label={t(projectSpaceKey('status'))}>{props =>
          <Select {...props} label={t(projectSpaceKey('status'))} width="full" disabled={!!pending} options={statusOptions}
            value={editing.fields.status} onValueChange={status => updateFields({ status: status as ProjectTaskStatus })} />}
        </FormField>
        <FormField label={t(projectSpaceKey('dueDate'))}>{props =>
          <Input {...props} type="date" lang={locale} disabled={!!pending} value={editing.fields.dueDate} onChange={dueDate => updateFields({ dueDate })} />}
        </FormField>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" size="md" disabled={!!pending} onClick={() => setEditing(undefined)}>{t('bots.cancel')}</Button>
        <Button type="submit" variant="cta" size="md" loading={pending === 'createTask' || pending === 'editTask'}
          disabled={!!pending || invalidTitle || invalidDescription || !editing.fields.title.trim()}>{t(projectSpaceKey('save'))}</Button>
      </div>
    </form> : selectedTask ? <>
      <div className="flex">
        <Button autoFocus variant="secondary" tone="quiet" size="md" className="-ml-2" onClick={() => setSelectedTaskId(undefined)}>
          <ArrowLeft size={14} aria-hidden />{t(projectSpaceKey('tasks'))}
        </Button>
      </div>
      <SettingsCard>
        <article className="flex flex-col gap-3 p-4">
          <div className="flex items-start justify-between gap-2">
            <h3 className="min-w-0 text-16 font-medium [overflow-wrap:anywhere]">{selectedTask.title}</h3>
            {taskActions(selectedTask)}
          </div>
          <div><Badge>{t(projectSpaceKey(selectedTask.status))}</Badge></div>
          {assignment(selectedTask)}
          {selectedTask.description && <p className="whitespace-pre-wrap text-13 [overflow-wrap:anywhere]">{selectedTask.description}</p>}
        </article>
      </SettingsCard>
    </> : <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Select label={t(projectSpaceKey('filter'))} width="sm" size="compact" value={filter} disabled={!!pending}
          onValueChange={value => {
            const next = value as ProjectTaskAssigneeFilter;
            if (next === filter) return;
            setFilter(next);
            void load(undefined, next);
          }}
          options={PROJECT_TASK_ASSIGNEE_FILTERS.map(value => ({ value, label: t(projectSpaceKey(value)) }))} />
        <div className="ml-auto flex flex-wrap gap-2">
          <ProjectSpaceRefresh disabled={!!pending} loading={items !== null && pending === 'tasks'}
            onClick={() => void load(undefined, filter)} />
          {canManage && <Button variant="cta" size="md" disabled={!!pending} onClick={() => setEditing({ fields: newTask })}>
            <Plus size={14} aria-hidden />{t(projectSpaceKey('addTask'))}
          </Button>}
        </div>
      </div>
      {items && <div className="grid items-start gap-3 md:grid-cols-3">
        {statusOptions.map(({ value, label }) => {
          const tasks = filtered.filter(task => task.status === value);
          return <section key={value} className="flex min-w-0 flex-col gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface)] p-2.5" aria-label={label}>
            <h3 className="flex items-center gap-2 px-1 pb-1 text-13 font-medium">{label}
              <Badge size="xs" className="tabular-nums">{count.format(tasks.length)}</Badge>
            </h3>
            {tasks.length === 0 ? <div className="px-1 pb-1 text-12 text-[var(--text-tertiary)]">
              <p>{t(projectSpaceKey('emptyTasks'))}</p>
              {canManage && value === 'todo' && filter === 'all' && <Button variant="secondary" tone="quiet" size="sm" compact
                className="-ml-2 mt-1" disabled={!!pending} onClick={() => setEditing({ fields: newTask })}>
                <Plus size={14} aria-hidden />{t(projectSpaceKey('addTask'))}
              </Button>}
            </div> : tasks.map(task => <SettingsCard key={task.id} role="article">
              <div className="flex min-w-0 items-start gap-1 p-2">
                <h4 className="min-w-0 flex-1" aria-label={task.title}>
                  <button type="button" aria-label={task.title} className="block min-h-7 w-full rounded-lg px-1.5 py-1 text-left hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                    onClick={() => setSelectedTaskId(task.id)}>
                    <span title={task.title} className="block truncate text-13 font-medium leading-[1.5]">{task.title}</span>
                    {task.description && <span className={`mt-1 line-clamp-2 [overflow-wrap:anywhere] ${SETTINGS_HINT}`}>{task.description}</span>}
                  </button>
                </h4>
                {taskActions(task)}
              </div>
              <div className="border-t border-[var(--border-default)] px-3 py-2">{assignment(task)}</div>
            </SettingsCard>)}
          </section>;
        })}
      </div>}
      {nextCursor && !error && <div><Button size="sm" variant="secondary" disabled={!!pending} onClick={() => void load(nextCursor, filter)}>{t(projectSpaceKey('more'))}</Button></div>}
    </>}
  </div>;
}

function ProjectFiles({ group }: { group: BotGroupDetail }) {
  const { t, i18n } = useTranslation();
  const { confirm } = useConfirmDialog();
  const { items, setItems, access, nextCursor, pending, error, run, load } = useWorkspaceItems<ProjectFile>(group.id, 'files');
  const [uploadFailures, setUploadFailures] = useState<Success['failed']>();
  const [downloadId, setDownloadId] = useState<string>();
  const locale = i18n?.resolvedLanguage ?? i18n?.language;
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
  const canManage = access.canManage && !group.archived;

  async function addFiles() {
    setUploadFailures(undefined);
    let uploaded = false;
    await run({ type: 'uploadFiles' }, result => {
      if (result.cancelled) return;
      setUploadFailures(result.failed);
      if (result.uploaded) {
        toast.success(t(projectSpaceKey('uploaded'), { count: result.uploaded }));
        uploaded = true;
      }
    });
    if (uploaded) void load();
  }

  async function remove(file: ProjectFile) {
    if (!canManage || pending) return;
    if (!await confirm({ title: t(projectSpaceKey('deleteFile')), description: file.name, confirmText: t(projectSpaceKey('deleteFileAction')),
      cancelText: t('bots.cancel'), confirmVariant: 'destructive' })) return;
    void run({ type: 'deleteFile', id: file.id }, () => setItems(previous => previous?.filter(item => item.id !== file.id) ?? null));
  }

  return <div className="flex flex-col gap-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      {access.maxUploadBytes !== undefined && canManage && <p className={SETTINGS_HINT}>
        {t(projectSpaceKey('uploadHint'), { size: formatBytes(access.maxUploadBytes, locale) })}
      </p>}
      <div className="ml-auto flex flex-wrap gap-2">
        <ProjectSpaceRefresh disabled={!!pending} loading={items !== null && pending === 'files'} onClick={() => void load()} />
        {canManage && <Button variant="cta" size="md" loading={pending === 'uploadFiles'} disabled={!!pending} onClick={() => void addFiles()}>
          <Upload size={14} aria-hidden />{t(projectSpaceKey('upload'))}
        </Button>}
      </div>
    </div>
    <WorkspaceFeedback error={error} pending={items === null && pending === 'files'} onRefresh={() => void load()} />
    {!!uploadFailures?.length && <SettingsNotice tone="error"><ul className="[overflow-wrap:anywhere]">
      {uploadFailures.map(({ name, errorCode }, index) => <li key={`${name}:${index}`}>{name} · {t(workspaceError(errorCode))}</li>)}
    </ul></SettingsNotice>}
    {items && (items.length ? <SettingsCard>{items.map(file => <SettingsRow key={file.id} wrap title={file.name}
      lead={<SettingsRowIcon><FileText size={16} aria-hidden /></SettingsRowIcon>}
      hint={`${formatBytes(file.sizeBytes, locale)} · ${date.format(new Date(file.createdAt))}`}
      trailing={<div className="flex flex-wrap items-center gap-1.5">
        <Button size="xs" variant="secondary" disabled={!!pending} loading={pending === 'downloadFile' && downloadId === file.id}
          onClick={() => {
            const { id, name, sizeBytes } = file;
            setDownloadId(id);
            void run({ type: 'downloadFile', file: { id, name, sizeBytes } }, () => {});
          }}>
          <Download size={14} aria-hidden />{t(projectSpaceKey('download'))}
        </Button>
        {canManage && <Button size="xs" variant="secondary" tone="danger" disabled={!!pending}
          onClick={() => void remove(file)}>{t(projectSpaceKey('remove'))}</Button>}
      </div>} />)}</SettingsCard> : <SettingsNotice>{t(projectSpaceKey('emptyFiles'))}</SettingsNotice>)}
    {nextCursor && !error && <div><Button size="sm" variant="secondary" disabled={!!pending} onClick={() => void load(nextCursor)}>{t(projectSpaceKey('more'))}</Button></div>}
  </div>;
}
