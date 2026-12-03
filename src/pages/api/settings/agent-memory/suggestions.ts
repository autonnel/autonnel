import { defineRoute } from '@/lib/api/define-route';
import { requireSessionUser } from '@/lib/auth/require-session-user';
import { makeMemorySuggestions } from '@/lib/agent/memory/suggestions';
import { suggestionAuthorNames } from '@/lib/agent/memory/authors';

export const GET = defineRoute('GET /api/settings/agent-memory/suggestions', { feature: 'SETTINGS_AGENT' }, async ({ request }) => {
  requireSessionUser(request);
  return { suggestions: await suggestionAuthorNames(await makeMemorySuggestions().list('pending')) };
});
