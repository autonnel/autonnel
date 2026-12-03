import type { APIRoute } from 'astro';
import { verifyPassword } from '@/lib/auth/password';
import { findTenantDomain, requestHost } from '@/lib/branding/domain-identity';
import { createLogger } from '@/lib/logger';
import { createMaintenanceUnlockToken } from '@/lib/auth/maintenance-unlock-token';
import { getClientIp } from '@/lib/api/client-ip';
import { enforceRateLimit, rateLimitKey, RATE_LIMITS } from '@/lib/adapters/rate-limit';
import { MAINTENANCE_COOKIE, maintenanceResponse } from '@/lib/storefront/maintenance';

const logger = createLogger('MaintenanceUnlock');

const COOKIE_MAX_AGE = 60 * 60 * 24;

function tooManyAttempts(retryAfterSeconds: number): Response {
  return new Response(null, {
    status: 429,
    headers: { 'Retry-After': String(retryAfterSeconds), 'Cache-Control': 'no-store' },
  });
}

export const POST: APIRoute = async ({ request, url, redirect }) => {
  let password = '';
  try {
    const contentType = request.headers.get('content-type') || '';
    if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      password = String(form.get('password') ?? '');
    } else {
      const body = (await request.json().catch(() => null)) as { password?: string } | null;
      password = body?.password ?? '';
    }
  } catch (err) {
    logger.warn('Failed to parse unlock body', { error: err });
  }

  const domain = await findTenantDomain(requestHost(request));

  if (!domain?.maintenanceEnabled) {
    return redirect('/', 303);
  }

  const hash = domain.maintenancePasswordHash;
  if (!hash) {
    return maintenanceResponse(domain);
  }

  if (password.length === 0) {
    return maintenanceResponse(domain, 'Incorrect password.');
  }

  // Throttle BEFORE bcrypt: a cost-factor-10 comparison is deliberately expensive, so an
  // unthrottled public path is both an online-guessing oracle and a CPU-exhaustion primitive.
  const byIp = await enforceRateLimit(
    rateLimitKey('maintenance:unlock:ip', getClientIp(request)),
    RATE_LIMITS.MAINTENANCE_UNLOCK_PER_IP,
  );
  const global = await enforceRateLimit(
    rateLimitKey('maintenance:unlock:global'),
    RATE_LIMITS.MAINTENANCE_UNLOCK_GLOBAL,
  );
  if (!byIp.allowed || !global.allowed) {
    return tooManyAttempts(Math.max(byIp.retryAfterSeconds, global.retryAfterSeconds));
  }

  const ok = await verifyPassword(password, hash);
  if (!ok) {
    return maintenanceResponse(domain, 'Incorrect password.');
  }

  const isHttps = url.protocol === 'https:';
  const unlockToken = await createMaintenanceUnlockToken(hash);
  const cookieParts = [
    `${MAINTENANCE_COOKIE}=${encodeURIComponent(unlockToken)}`,
    `Max-Age=${COOKIE_MAX_AGE}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isHttps) cookieParts.push('Secure');

  return new Response(null, {
    status: 303,
    headers: {
      Location: '/',
      'Set-Cookie': cookieParts.join('; '),
      'Cache-Control': 'no-store',
    },
  });
};
