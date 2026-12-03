import { defineRoute, ApiError } from '@/lib/api/define-route';
import { requireSessionUser } from '@/lib/auth/require-session-user';
import { makeMemoryRepository } from '@/lib/agent/memory/repository';
import { memoryRouteContext, settingsCanSeeTarget } from '@/lib/agent/memory/access';
import { withAuthorNames } from '@/lib/agent/memory/authors';

export const GET = defineRoute('GET /api/settings/agent-memory/revisions', { feature: 'SETTINGS_AGENT' }, async ({ request }) => {
  requireSessionUser(request);
  const target = new URL(request.url).searchParams.get('target') ?? '';
  if (!(await settingsCanSeeTarget(target, memoryRouteContext()))) throw new ApiError(404, 'Not found.');
  return { revisions: await withAuthorNames(await makeMemoryRepository().listRevisions(target)) };
});
