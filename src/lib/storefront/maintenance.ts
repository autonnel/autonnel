import type { Domain } from '@prisma/client';
import { verifyMaintenanceUnlockToken } from '@/lib/auth/maintenance-unlock-token';
import { NOINDEX_ROBOTS_DIRECTIVE } from '@/lib/seo/robots';

export const MAINTENANCE_COOKIE = 'maintenance_pass';

type MaintenanceFields = Pick<Domain, 'maintenanceEnabled' | 'maintenanceMessage' | 'maintenancePasswordHash'>;

export function isMaintenanceGatedPath(pathname: string): boolean {
  return pathname.startsWith('/storefront/') || pathname.startsWith('/n/');
}

// The unlock cookie is host-only, so a bypass on one domain never opens another.
export async function isMaintenanceLocked(
  domain: Pick<MaintenanceFields, 'maintenanceEnabled' | 'maintenancePasswordHash'> | null,
  unlockToken: string | undefined,
): Promise<boolean> {
  if (!domain?.maintenanceEnabled) return false;
  if (!domain.maintenancePasswordHash || !unlockToken) return true;
  return !(await verifyMaintenanceUnlockToken(unlockToken, domain.maintenancePasswordHash));
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

// Rendered inline rather than as a page: Astro never routes src/pages/_* files, so a rewrite has no target.
export function maintenanceResponse(domain: Pick<MaintenanceFields, 'maintenanceMessage' | 'maintenancePasswordHash'> | null, error?: string): Response {
  const message = domain?.maintenanceMessage ? `<p class="message">${escapeHtml(domain.maintenanceMessage)}</p>` : '';
  const alert = error ? `<div class="error" role="alert">${escapeHtml(error)}</div>` : '';
  const form = domain?.maintenancePasswordHash
    ? `<form method="POST" action="/api/shop/maintenance-unlock">
<label for="password">Maintenance password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required>
<button type="submit">Unlock</button>
</form>`
    : '';
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="${NOINDEX_ROBOTS_DIRECTIVE}"><title>Site under maintenance</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:#F7F7F8;color:#111827;font-family:ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}
main{width:100%;max-width:480px;background:#fff;border:1px solid #E5E7EB;border-radius:10px;padding:28px}
.status{font-family:ui-monospace,monospace;font-size:11.5px;color:#6B7280}h1{font-size:20px;font-weight:600;margin:8px 0}
p{font-size:13.5px;line-height:1.6;color:#4B5563;margin:0}.message{margin-top:14px;white-space:pre-line}
.error{margin-top:16px;padding:10px 12px;border:1px solid #FCA5A5;background:#FEF2F2;border-radius:7px;color:#B91C1C;font-size:12.5px}
form{margin-top:24px;display:flex;flex-direction:column;gap:8px}label{font-size:11.5px;text-transform:uppercase;letter-spacing:.04em;color:#6B7280}
input{height:36px;padding:0 12px;border:1px solid #E5E7EB;border-radius:7px;font-size:13.5px}
button{height:36px;border:0;border-radius:7px;background:#111827;color:#fff;font-size:13px;font-weight:500;cursor:pointer}
</style></head><body><main>
<div class="status">503</div><h1>Site under maintenance</h1>
<p>This site is temporarily unavailable while we perform scheduled maintenance.</p>
${message}${alert}${form}
</main></body></html>`;
  return new Response(html, {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Retry-After': '3600',
      'X-Robots-Tag': NOINDEX_ROBOTS_DIRECTIVE,
    },
  });
}
