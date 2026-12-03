import { defineRoute, ApiError } from '@/lib/api/define-route';
import { requireSessionUser } from '@/lib/auth/require-session-user';
import { makeMemoryRepository, STORE_CORE_MAX } from '@/lib/agent/memory/repository';
import { MemoryError, STORE_OWNER_KEY } from '@/lib/agent/memory/types';

export const GET = defineRoute('GET /api/settings/agent-memory/core', { feature: 'SETTINGS_AGENT' }, async ({ request }) => {
  requireSessionUser(request);
  return { memory: await makeMemoryRepository().readCore(STORE_OWNER_KEY), limit: STORE_CORE_MAX };
});

export const PUT = defineRoute('PUT /api/settings/agent-memory/core', { feature: 'SETTINGS_AGENT' }, async ({ input, request }) => {
  const userId = requireSessionUser(request);
  if (typeof input?.text !== 'string') throw new ApiError(400, 'text is required.');
  try {
    const memory = await makeMemoryRepository().writeCore(STORE_OWNER_KEY, input.text, { kind: 'person', userId, reason: 'Edited in Settings' });
    return { memory, limit: STORE_CORE_MAX };
  } catch (error) {
    if (error instanceof MemoryError) throw new ApiError(400, error.message);
    throw error;
  }
});
