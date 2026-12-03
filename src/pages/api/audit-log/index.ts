import { defineRoute, ApiError } from '@/lib/api/define-route';
import { AuditQueryError, auditQueryFromSearchParams } from '@/lib/audit/query';
import { listAuditLog } from '@/lib/audit/read';
import { getPrincipal } from '@/modules/identity/published/principal';

export const GET = defineRoute('GET /api/audit-log', { feature: 'SETTINGS_AUDIT' }, async ({ query }) => {
  const principal = getPrincipal();
  if (!principal) throw new ApiError(401, 'Unauthorized');
  try {
    return await listAuditLog(auditQueryFromSearchParams(query), principal.userId);
  } catch (err) {
    if (err instanceof AuditQueryError) throw new ApiError(400, err.message);
    throw err;
  }
});
