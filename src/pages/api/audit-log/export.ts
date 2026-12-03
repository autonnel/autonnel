import type { APIRoute } from 'astro';
import { featureDenial } from '@/lib/api/feature-denial';
import { AuditQueryError, auditQueryFromSearchParams } from '@/lib/audit/query';
import { exportAuditLog } from '@/lib/audit/read';
import { auditCsv, auditCsvFilename } from '@/lib/audit/csv';
import { getPrincipal } from '@/modules/identity/published/principal';

export const GET: APIRoute = async ({ request }) => {
  const denied = featureDenial('SETTINGS_AUDIT');
  if (denied) return denied;
  const principal = getPrincipal()!;
  let result;
  try {
    result = await exportAuditLog(auditQueryFromSearchParams(new URL(request.url).searchParams), principal.userId);
  } catch (err) {
    if (!(err instanceof AuditQueryError)) throw err;
    return new Response(JSON.stringify({ error: err.message }), { status: 400, headers: { 'content-type': 'application/json' } });
  }
  return new Response(auditCsv(result.rows), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${auditCsvFilename(result.from, result.to)}"`,
      'cache-control': 'no-store',
      ...(result.truncated ? { 'x-audit-export-truncated': 'true' } : {}),
    },
  });
};
