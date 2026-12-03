import { defineRoute, ApiError } from '@/lib/api/define-route';
import { requireSessionUser, totpErrorToApi } from '@/lib/auth/require-session-user';
import { unlockPage, PageNotFoundError } from '@/lib/pages/page-lock-service';
import { pageLockDb } from './lock';

export const POST = defineRoute('POST /api/page/:pageId/unlock', { feature: 'PAGES_LOCK' }, async ({ params, input, request }) => {
  const userId = requireSessionUser(request);
  const code = typeof input?.code === 'string' ? input.code : '';
  if (!code) throw new ApiError(400, 'Enter the 6-digit code.');
  try {
    await unlockPage(pageLockDb(), params.pageId!, userId, code);
    return { ok: true } as const;
  } catch (err) {
    if (err instanceof PageNotFoundError) throw new ApiError(404, err.message);
    return totpErrorToApi(err);
  }
});
