import { defineRoute } from '@/lib/api/define-route';
import { requireSessionUser } from '@/lib/auth/require-session-user';
import { listGuides } from '@/lib/agent/guides';

export const GET = defineRoute('GET /api/settings/agent-memory/guides', { feature: 'SETTINGS_AGENT' }, async ({ request }) => {
  requireSessionUser(request);
  return { guides: listGuides() };
});
