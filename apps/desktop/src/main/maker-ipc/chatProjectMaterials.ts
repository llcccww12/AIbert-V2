import { z } from 'zod';
import { PROJECT_MATERIAL_BODY_MAX_BYTES, PROJECT_MATERIAL_TITLE_MAX, type ChatServerApi } from '../../shared/botGroupChat.js';
import { chatId, type ChatRequest } from './chatServerGroupCore.js';
import { draftProjectNotes } from './chatProjectDraft.js';
import { ChatResponseError } from './chatServerErrors.js';

const title = z.string().trim().min(1).refine(value => Array.from(value).length <= PROJECT_MATERIAL_TITLE_MAX);
const body = z.string().refine(value => Boolean(value.trim()) && Buffer.byteLength(value, 'utf8') <= PROJECT_MATERIAL_BODY_MAX_BYTES);
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const materialFields = { title, body };
const metadata = z.object({ id: chatId, title, revision, updatedAt: z.string().datetime({ offset: true }) });
const materialResponse = z.object({ material: metadata.extend({ body }) });
const listedMaterials = z.object({ materials: z.array(metadata).max(100), canManage: z.boolean(), nextCursor: chatId.optional() });
const inputSchema = z.object({ groupId: chatId, action: z.discriminatedUnion('type', [
  z.object({ type: z.literal('list'), before: chatId.optional() }).strict(),
  z.object({ type: z.literal('get'), id: chatId }).strict(),
  z.object({ type: z.literal('create'), ...materialFields }).strict(),
  z.object({ type: z.literal('update'), id: chatId, ...materialFields, expectedRevision: revision }).strict(),
  z.object({ type: z.literal('delete'), id: chatId, expectedRevision: revision }).strict(),
  z.object({ type: z.literal('draft'), range: z.object({ from: z.string().datetime(), until: z.string().datetime() }).strict().optional() }).strict(),
]) }).strict();

export function createProjectMaterialsApi(
  request: ChatRequest,
  available: () => boolean,
  current: () => boolean,
  requestDraft?: (prompt: string, signal: AbortSignal) => Promise<string | null>,
  rangeAvailable: () => boolean = () => false,
): NonNullable<ChatServerApi['projectMaterials']> {
  let drafting = false;
  return async input => {
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) return { ok: false, errorCode: 'INVALID_INPUT' };
    if (!available()) return { ok: false, errorCode: 'UNSUPPORTED_CAPABILITY' };
    const { groupId, action } = parsed.data;
    const route = `/conversations/${groupId}/materials`;
    const list = async (before?: string) => listedMaterials.parse(await request(before ? `${route}?before=${before}` : route));
    try {
      switch (action.type) {
        case 'list': return { ok: true, ...await list(action.before) };
        case 'get': return { ok: true, ...materialResponse.parse(await request(`${route}/${action.id}`)) };
        case 'create': return { ok: true, ...materialResponse.parse(await request(route, 'POST', { title: action.title, body: action.body })) };
        case 'update': return { ok: true, ...materialResponse.parse(await request(`${route}/${action.id}`, 'PATCH', {
          title: action.title, body: action.body, expectedRevision: action.expectedRevision,
        })) };
        case 'delete': return { ok: true, ...z.object({ deleted: z.literal(true) }).parse(await request(`${route}/${action.id}`, 'DELETE', {
          expectedRevision: action.expectedRevision,
        })) };
        case 'draft': {
          if (!requestDraft) return { ok: false, errorCode: 'UNSUPPORTED_CAPABILITY' };
          if (!(await list()).canManage) return { ok: false, errorCode: 'PERMISSION_DENIED' };
          if (drafting) return { ok: false, errorCode: 'REQUEST_FAILED' };
          drafting = true;
          try {
            if (action.range && !rangeAvailable()) return { ok: false, errorCode: 'UNSUPPORTED_CAPABILITY' };
            const result = await draftProjectNotes({
              request, groupId, range: action.range, generate: requestDraft,
              authorized: async () => current() && (await list()).canManage && current(),
            });
            if (!result.ok || !result.draft) return result;
            return { ...result, draft: z.object(materialFields).parse(result.draft) };
          } finally {
            drafting = false;
          }
        }
      }
    } catch (error) {
      if (!current()) return { ok: false, errorCode: 'OWNER_CHANGED' };
      if (error instanceof ChatResponseError) {
        const codes: Record<number, string> = { 400: 'INVALID_INPUT', 401: 'AUTH_REQUIRED', 403: 'PERMISSION_DENIED', 404: 'NOT_FOUND', 409: 'REVISION_CONFLICT' };
        return { ok: false, errorCode: codes[error.status] ?? 'REQUEST_FAILED' };
      }
      return { ok: false, errorCode: action.type === 'draft' ? 'DRAFT_FAILED' : 'REQUEST_FAILED' };
    }
  };
}
