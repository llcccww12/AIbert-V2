import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { MarkdownRenderer } from '@/components/chat/MarkdownRenderer';
import { Button } from '@/components/ui/button';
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
  type ProjectMaterial,
  type ProjectMaterialsResult,
} from '../../../shared/botGroupChat';
import { chatErrorKey } from './chatError';

const groupMaterialsKey = (name: string) => `bots.groupChat.materials.${name}`;

type Action = Parameters<NonNullable<ChatServerApi['projectMaterials']>>[0]['action'];
type MaterialSummary = Pick<ProjectMaterial, 'id' | 'title'>;
type View = { kind: 'list' } | { kind: 'read'; material: ProjectMaterial }
  | { kind: 'edit'; title: string; body: string; original?: ProjectMaterial };
type Failure = { operation: Action['type']; code?: string };
const AUTHORIZATION_ERRORS = new Set(['PERMISSION_DENIED', 'FORBIDDEN', 'ROLE_REQUIRED', 'OWNER_REQUIRED', 'AUTH_REQUIRED', 'OWNER_CHANGED', 'NOT_MEMBER']);
// Material text comes from other members and can contain tracking image URLs.
const noExternalImage = () => null;

function failureKey({ code, operation }: Failure) {
  if (code === 'REVISION_CONFLICT') return groupMaterialsKey('conflict');
  if (code === 'NO_MESSAGES') return 'bots.groupChat.timeline.emptyTitle';
  if (code && AUTHORIZATION_ERRORS.has(code)) return chatErrorKey(code === 'PERMISSION_DENIED' ? 'FORBIDDEN' : code);
  return groupMaterialsKey(operation === 'create' || operation === 'update' ? 'saveError' : `${operation}Error`);
}

type MaterialsProps = { groupId: string; owner: boolean };

export function ChatGroupMaterials(props: MaterialsProps) {
  const scope = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  return <GroupMaterialsPanel key={`${scope.dataOwnerId}:${scope.generation}:${props.groupId}`} {...props} />;
}

function GroupMaterialsPanel({ groupId, owner }: MaterialsProps) {
  const { t } = useTranslation();
  const { confirm } = useConfirmDialog();
  const [materials, setMaterials] = useState<MaterialSummary[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string>();
  const [serverAllowsManage, setServerAllowsManage] = useState(false);
  const [view, setView] = useState<View>({ kind: 'list' });
  const [pending, setPending] = useState<Action['type'] | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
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
    if (!await confirm({ title: t(groupMaterialsKey('removeTitle')), description: t(groupMaterialsKey('removeHint')),
      confirmText: t(groupMaterialsKey('remove')), cancelText: t('bots.cancel'), confirmVariant: 'destructive' })
      || !mounted.current || !isDataOwnerGenerationCurrent(account)) return;
    await run({ type: 'delete', id: material.id, expectedRevision: material.revision }, result => {
      if (!result.deleted) return false;
      setMaterials(list => list?.filter(item => item.id !== material.id) ?? null);
      setView({ kind: 'list' });
      return true;
    });
  }

  const showList = () => { setFailure(null); setView({ kind: 'list' }); };
  const edit = ({ title, body }: { title: string; body: string }, original?: ProjectMaterial) => {
    setFailure(null);
    setView({ kind: 'edit', title, body, original });
  };
  const draft = () => run({ type: 'draft' }, result => {
    if (!result.draft) return false;
    edit(result.draft);
    return true;
  });

  const notice = failure && <SettingsNotice tone="error"
    action={failure.operation === 'list' ? <Button size="sm" variant="secondary" onClick={() => void load()}>{t('commonUi.retry')}</Button> : undefined}>
    {t(failureKey(failure))}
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
          loading={pending !== null}>{t(groupMaterialsKey('save'))}</Button>
      </div>
    </form>;
  }

  if (view.kind === 'read') {
    const { material } = view;
    return <article className="flex min-w-0 flex-col gap-4">
      {notice}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" disabled={pending !== null} onClick={showList}>{t(groupMaterialsKey('back'))}</Button>
        {canManage && <>
          <Button variant="secondary" size="sm" disabled={pending !== null} onClick={() => edit(material, material)}>{t(groupMaterialsKey('edit'))}</Button>
          <Button variant="secondary" tone="danger" size="sm" loading={pending === 'delete'} onClick={() => void remove(material)}>{t(groupMaterialsKey('remove'))}</Button>
        </>}
      </div>
      <h3 className="text-16 font-medium text-[var(--text-primary)] [overflow-wrap:anywhere]">{material.title}</h3>
      <div className="min-w-0 text-14 text-[var(--text-primary)] [overflow-wrap:anywhere]">
        <MarkdownRenderer content={material.body} workingDir="" allowPrivilegedLinks={false} resolveImageSrc={noExternalImage} />
      </div>
    </article>;
  }

  return <div className="flex min-w-0 flex-col gap-3">
    {notice}
    {canManage && <div className="flex flex-wrap gap-2">
      <Button variant="cta" size="sm" disabled={pending !== null} onClick={() => edit({ title: '', body: '' })}>
        <Plus size={14} aria-hidden />{t(groupMaterialsKey('add'))}
      </Button>
      <Button variant="secondary" size="sm" disabled={pending !== null} loading={pending === 'draft'}
        onClick={() => void draft()}>{t(groupMaterialsKey('draft'))}</Button>
    </div>}
    {pending === 'list' || pending === 'get' ? <div className="flex justify-center py-4" role="status">
      <Spinner size={16} /><span className="sr-only">{t(groupMaterialsKey('loading'))}</span>
    </div> : null}
    {materials && (materials.length ? <SettingsCard>
      {materials.map(material => <SettingsRow key={material.id} title={material.title} chevron disabled={pending !== null}
        onClick={() => void read(material.id)} />)}
    </SettingsCard> : <SettingsNotice>{t(groupMaterialsKey(canManage ? 'emptyOwner' : 'empty'))}</SettingsNotice>)}
    {materials && nextCursor && <div>
      <Button variant="secondary" size="sm" loading={pending === 'list'} disabled={pending !== null}
        onClick={() => void load(nextCursor)}>{t(groupMaterialsKey('more'))}</Button>
    </div>}
  </div>;
}

function bodyTooLong(body: string) {
  return new TextEncoder().encode(body).length > PROJECT_MATERIAL_BODY_MAX_BYTES;
}
