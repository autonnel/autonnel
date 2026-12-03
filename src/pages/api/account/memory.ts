import { defineRoute, ApiError } from '@/lib/api/define-route';
import { requireSessionUser } from '@/lib/auth/require-session-user';
import { makeMemoryRepository, PERSONAL_CORE_MAX } from '@/lib/agent/memory/repository';
import { MemoryError } from '@/lib/agent/memory/types';

const view = async (userId: string) => {
  const repository = makeMemoryRepository();
  const [memory, revisions] = await Promise.all([repository.readCore(userId), repository.listRevisions(`core:${userId}`)]);
  const named = revisions.map((r) => ({ ...r, authorName: r.authorKind === 'person' ? 'You' : null }));
  return { memory, revisions: named, limit: PERSONAL_CORE_MAX };
};

export const GET = defineRoute('GET /api/account/memory', { feature: 'AGENT' }, async ({ request }) => view(requireSessionUser(request)));

export const PUT = defineRoute('PUT /api/account/memory', { feature: 'AGENT' }, async ({ input, request }) => {
  const userId = requireSessionUser(request);
  const repository = makeMemoryRepository();
  try {
    if (input && 'restore' in input && typeof input.restore === 'string') {
      const revision = await repository.getRevision(input.restore);
      if (!revision || revision.target !== `core:${userId}`) throw new ApiError(404, 'Not found.');
      await repository.restoreRevision(revision.id, { kind: 'person', userId });
    } else if (input && 'text' in input && typeof input.text === 'string') {
      await repository.writeCore(userId, input.text, { kind: 'person', userId, reason: 'Edited by you' });
    } else {
      throw new ApiError(400, 'text is required.');
    }
  } catch (error) {
    if (error instanceof MemoryError) throw new ApiError(400, error.message);
    throw error;
  }
  return view(userId);
});
