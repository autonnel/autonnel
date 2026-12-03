import { defineRoute, ApiError } from '@/lib/api/define-route';
import { requireSessionUser } from '@/lib/auth/require-session-user';
import { memoryRouteContext, visibleNoteOr404 } from '@/lib/agent/memory/access';
import { MemoryError } from '@/lib/agent/memory/types';

const memoryErrors = async <T>(fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof MemoryError) throw new ApiError(400, error.message);
    throw error;
  }
};

export const GET = defineRoute('GET /api/settings/agent-memory/notes/:id', { feature: 'SETTINGS_AGENT' }, async ({ request, params }) => {
  requireSessionUser(request);
  return { note: await visibleNoteOr404(memoryRouteContext(), params.id ?? '') };
});

export const PUT = defineRoute('PUT /api/settings/agent-memory/notes/:id', { feature: 'SETTINGS_AGENT' }, async ({ input, request, params }) => {
  const userId = requireSessionUser(request);
  const ctx = memoryRouteContext();
  const note = await visibleNoteOr404(ctx, params.id ?? '');
  const author = { kind: 'person' as const, userId, reason: 'Edited in Settings' };
  const patch = {
    ...(typeof input?.title === 'string' ? { title: input.title } : {}),
    ...(typeof input?.summary === 'string' ? { summary: input.summary } : {}),
    ...(typeof input?.body === 'string' ? { body: input.body } : {}),
  };
  let saved = note;
  if (Object.keys(patch).length) saved = await memoryErrors(() => ctx.notes.update(note.id, patch, author));
  if (input?.archived === false && saved.archivedAt) saved = await ctx.notes.unarchive(note.id, { ...author, reason: 'Restored from the archive' });
  return { note: saved };
});

export const DELETE = defineRoute('DELETE /api/settings/agent-memory/notes/:id', { feature: 'SETTINGS_AGENT' }, async ({ request, params }) => {
  const userId = requireSessionUser(request);
  const ctx = memoryRouteContext();
  const note = await visibleNoteOr404(ctx, params.id ?? '');
  return { note: await ctx.notes.archive(note.id, { kind: 'person', userId, reason: 'Archived in Settings' }) };
});
