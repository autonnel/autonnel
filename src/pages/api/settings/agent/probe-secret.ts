import { defineRoute } from '@/lib/api/define-route';
import { requireSessionUser } from '@/lib/auth/require-session-user';
import { rotateProbeSecret } from '@/lib/agent/probe/secret';

export const POST = defineRoute('POST /api/settings/agent/probe-secret', { feature: 'SETTINGS_AGENT' }, async ({ request }) => {
  requireSessionUser(request);
  await rotateProbeSecret();
  return { rotatedAt: new Date().toISOString() };
});
