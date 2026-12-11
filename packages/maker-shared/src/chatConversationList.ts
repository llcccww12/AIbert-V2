/** Account-scoped projection. Never persist messages or turn a failed write into a local hide. */
export interface ConversationListState { conversationId: string; hidden: boolean; revision: number }
export interface HiddenChatGroup { id: string; name: string; revision: number }
export type HiddenChatGroupsAction = { type: 'list' } | { type: 'restore'; id: string; revision: number };

type HiddenRoom = { id: string; name: string; state: string; kind: string; archived: boolean; dissolved_at?: string | null; list_hidden: boolean; list_revision: number };
type Request = <T>(path: string, method?: 'GET' | 'POST', body?: unknown) => Promise<T>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function state(value: unknown): ConversationListState {
  const row = value as ConversationListState | null;
  if (!row || !uuid.test(row.conversationId) || typeof row.hidden !== 'boolean'
    || !Number.isSafeInteger(row.revision) || row.revision < 1) throw new Error('INVALID_CHAT_LIST_STATE');
  return row;
}

async function* recoveryRooms(request: Request) {
  let after: string | undefined;
  do {
    const path = '/conversations?limit=100&includeHidden=true' + (after ? '&after=' + after : '');
    const page = await request<HiddenRoom[]>(path);
    if (!Array.isArray(page)) throw new Error('INVALID_CHAT_LIST');
    for (const room of page) {
      if (!room || !uuid.test(room.id) || (after && room.id <= after)) throw new Error('INVALID_CHAT_PAGE');
      after = room.id;
      if (room.state !== 'joined' || room.kind !== 'group' || room.archived || room.dissolved_at) continue;
      if (typeof room.name !== 'string' || typeof room.list_hidden !== 'boolean'
        || !Number.isSafeInteger(room.list_revision) || room.list_revision < (room.list_hidden ? 1 : 0)) {
        throw new Error('INVALID_CHAT_LIST_STATE');
      }
      yield room;
    }
    if (page.length < 100) return;
  } while (after);
}

/** One instance per account/realm, shared by its roster, settings and subscriptions. */
export function createConversationListState() {
  const rows = new Map<string, ConversationListState>();
  const listeners = new Set<(row: ConversationListState) => void>();
  let synced = false;
  let syncing: Promise<void> | null = null;
  const merge = (value: unknown) => {
    const row = state(value);
    if ((rows.get(row.conversationId)?.revision ?? 0) >= row.revision) return;
    rows.set(row.conversationId, row);
    for (const notify of listeners) notify(row);
  };
  // Reconnects force a full authoritative read; ordinary refreshes share the initial
  // read and then rely on account events, rather than downloading every page again.
  const sync = (request: Request, force = true): Promise<void> => {
    if (syncing) return syncing;
    if (!force && synced) return Promise.resolve();
    synced = false;
    syncing = (async () => {
      let after: string | undefined;
      do {
        const page = await request<unknown[]>(`/conversation-list-state?limit=100${after ? `&after=${after}` : ''}`);
        if (!Array.isArray(page)) throw new Error('INVALID_CHAT_LIST_STATE');
        for (const value of page) merge(value);
        const next = page.length === 100 ? state(page.at(-1)).conversationId : undefined;
        if (next && after && next <= after) throw new Error('INVALID_CHAT_PAGE');
        after = next;
      } while (after);
      synced = true;
    })().finally(() => { syncing = null; });
    return syncing;
  };
  const observeRoom = (room: HiddenRoom) => {
    if (room.list_revision > 0) merge({ conversationId: room.id, hidden: room.list_hidden, revision: room.list_revision });
    return rows.get(room.id);
  };
  const writeHidden = async (request: Request, id: string, hidden: boolean, operationId: string, expectedRevision: number) => {
    const result = state(await request('/conversations/' + id + '/list-state', 'POST', { operationId, hidden, expectedRevision }));
    if (result.conversationId !== id || result.hidden !== hidden || result.revision <= expectedRevision) {
      throw new Error('INVALID_CHAT_LIST_STATE');
    }
    merge(result);
    if (rows.get(id)?.hidden !== hidden) throw new Error('REVISION_CONFLICT');
  };
  return {
    merge,
    hidden: (id: string) => rows.get(id)?.hidden === true,
    get: (id: string) => rows.get(id),
    revision: (id: string) => rows.get(id)?.revision ?? 0,
    ids: () => [...rows.keys()],
    subscribe(notify: (row: ConversationListState) => void) { listeners.add(notify); return () => { listeners.delete(notify); }; },
    sync,
    ensureSynced: (request: Request) => sync(request, false),
    // A reset's head may be newer than the start of an existing scan. Finish that
    // scan first, then read again so resubscribing at the supplied head loses no gap.
    async resync(request: Request) { if (syncing) await syncing; await sync(request); },
    async setHidden(request: Request, id: string, hidden: boolean, operationId: string) {
      if (!uuid.test(id)) throw new Error('INVALID_CHAT_ID');
      // Read first, including after leaving. A lost acknowledgement is safe to retry.
      await this.sync(request);
      if ((rows.get(id)?.hidden ?? false) === hidden) return;
      await writeHidden(request, id, hidden, operationId, rows.get(id)?.revision ?? 0);
    },
    async listHiddenGroups(request: Request): Promise<HiddenChatGroup[]> {
      const groups: HiddenChatGroup[] = [];
      for await (const room of recoveryRooms(request)) {
        const row = observeRoom(room);
        if (room.list_hidden && row?.hidden && row.revision === room.list_revision) {
          groups.push({ id: room.id, name: room.name, revision: row.revision });
        }
      }
      return groups.filter(group => rows.get(group.id)?.revision === group.revision);
    },
    async restoreHiddenGroup(request: Request, id: string, revision: number, operationId: string) {
      if (!uuid.test(id)) throw new Error('INVALID_CHAT_ID');
      if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('INVALID_CHAT_LIST_STATE');
      for await (const room of recoveryRooms(request)) {
        if (room.id !== id) continue;
        const row = observeRoom(room);
        if (!room.list_hidden && !row?.hidden) return;
        if (!room.list_hidden || !row?.hidden || room.list_revision !== revision || row.revision !== revision) {
          throw new Error('REVISION_CONFLICT');
        }
        await writeHidden(request, id, false, operationId, revision);
        return;
      }
      throw new Error('CONVERSATION_NOT_FOUND');
    },
  };
}
