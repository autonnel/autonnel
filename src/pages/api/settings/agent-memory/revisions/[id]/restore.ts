import { defineRoute, ApiError } from '@/lib/api/define-route';
import { requireSessionUser } from '@/lib/auth/require-session-user';
import { makeMemoryRepository } from '@/lib/agent/memory/repository';
import { memoryRouteContext, settingsCanSeeTarget } from '@/lib/agent/memory/access';
import { MemoryError } from '@/lib/agent/memory/types';

export const POST = defineRoute('POST /api/settings/agent-memory/revisions/:id/restore', { feature: 'SETTINGS_AGENT' }, async ({ request, params }) => {
  const userId = requireSessionUser(request);
  const ctx = memoryRouteContext();
  const repository = makeMemoryRepository();
  const revision = await repository.getRevision(params.id ?? '');
  if (!revision || !(await settingsCanSeeTarget(revision.target, ctx))) throw new ApiError(404, 'Not found.');
  const author = { kind: 'person' as const, userId, reason: `Restored revision ${revision.id}` };
  try {
    if (revision.target.startsWith('note:')) await ctx.notes.restoreSnapshot(revision.target.slice('note:'.length), revision.before, author);
    else await repository.restoreRevision(revision.id, { kind: 'person', userId });
  } catch (error) {
    if (error instanceof MemoryError) throw new ApiError(400, error.message);
    throw error;
  }
  return { ok: true as const };
});
