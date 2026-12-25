import { defineRoute, ApiError } from '@/lib/api/define-route';
import { getPermissionRepository, MemberNotFoundError, UserCodeTakenError } from '@/lib/rbac/repository';

const CODE_RE = /^[A-Z0-9]{2,10}$/;

export const PUT = defineRoute('PUT /api/permissions/users/:userId/code', { feature: 'SETTINGS_USERS' }, async ({ input, params }) => {
  const userId = params.userId as string;
  const raw = input?.code;
  if (raw !== null && typeof raw !== 'string') throw new ApiError(400, 'code must be a string or null');
  const code = raw?.trim().toUpperCase() || null;
  if (code && !CODE_RE.test(code)) throw new ApiError(400, 'Code must be 2-10 letters or digits');
  try {
    await getPermissionRepository().setUserCode(userId, code);
  } catch (err) {
    if (err instanceof UserCodeTakenError) throw new ApiError(409, err.message);
    if (err instanceof MemberNotFoundError) throw new ApiError(404, err.message);
    throw err;
  }
  return { success: true as const, userId, code };
});
