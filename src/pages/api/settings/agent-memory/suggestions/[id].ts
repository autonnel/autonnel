import { defineRoute, ApiError } from '@/lib/api/define-route';
import { requireSessionUser } from '@/lib/auth/require-session-user';
import { makeMemorySuggestions, STALE_SUGGESTION } from '@/lib/agent/memory/suggestions';
import { MemoryError } from '@/lib/agent/memory/types';

export const POST = defineRoute('POST /api/settings/agent-memory/suggestions/:id', { feature: 'SETTINGS_AGENT' }, async ({ input, request, params }) => {
  const userId = requireSessionUser(request);
  const decision = input?.decision;
  if (decision !== 'accept' && decision !== 'dismiss') throw new ApiError(400, 'decision must be accept or dismiss.');
  try {
    return { suggestion: await makeMemorySuggestions().decide(params.id ?? '', decision, userId) };
  } catch (error) {
    if (error instanceof MemoryError) throw new ApiError(error.message.startsWith('Suggestion not found') ? 404 : error.message.includes('already decided') || error.message === STALE_SUGGESTION ? 409 : 400, error.message);
    throw error;
  }
});
