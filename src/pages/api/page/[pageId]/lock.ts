import { defineRoute, ApiError } from '@/lib/api/define-route';
import { getBasePrisma } from '@/lib/db';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { requireSessionUser, totpErrorToApi } from '@/lib/auth/require-session-user';
import { lockPage, PageNotFoundError, type PageLockDb } from '@/lib/pages/page-lock-service';

export function pageLockDb(): PageLockDb {
  return { page: getTenantPrisma().page, userTotp: getBasePrisma().userTotp } as unknown as PageLockDb;
}

export const POST = defineRoute('POST /api/page/:pageId/lock', { feature: 'PAGES_LOCK' }, async ({ params, request }) => {
  const userId = requireSessionUser(request);
  try {
    const { lockedAt } = await lockPage(pageLockDb(), params.pageId!, userId);
    return { lockedAt: lockedAt.toISOString() };
  } catch (err) {
    if (err instanceof PageNotFoundError) throw new ApiError(404, err.message);
    return totpErrorToApi(err);
  }
});
