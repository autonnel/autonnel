// Webhook routes resolve tenancy themselves and verify-then-enter their own ALS scope.
import type { APIContext, MiddlewareNext } from 'astro';
import { makeIdentity } from '@/composition/make-identity';
import { SESSION_COOKIE } from '@/composition/identity-deps';
import { getCurrentPrincipal } from '@/modules/identity/infra/als-tenant-context';
import { setRuntimeEnv, getRuntimeEnv } from '@/lib/runtime/env';
import { resolveSessionSecret } from '@/lib/services/session-secret';
import { isAdminHost, isPublicStorefrontPath } from '@/lib/runtime/admin-host';
import { resolveSetupState, isSetupExemptPath } from '@/lib/auth/setup-state';
import { checkAuth } from '@/lib/auth/middleware';
import { getBasePrisma, enableRequestMemo } from '@/lib/db';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { isNoindexHost } from '@/lib/seo/noindex';
import { findTenantDomain } from '@/lib/branding/domain-identity';
import { isMaintenanceGatedPath, isMaintenanceLocked, maintenanceResponse, MAINTENANCE_COOKIE } from '@/lib/storefront/maintenance';
import { NOINDEX_ROBOTS_DIRECTIVE } from '@/lib/seo/robots';
import { ensureNodeScheduler } from '@/composition/node-scheduler';
import { installEventWatchDispatch } from '@/composition/event-watch-dispatch';
import { serveDomainFile } from '@/lib/storefront/domain-files';
import { beginRequestAudit } from '@/lib/tenant/context';
import { requestAuditActor } from '@/lib/audit/actor';
import { recordRequestFallback } from '@/lib/audit/request-fallback';

type CfContext = { waitUntil(task: Promise<unknown>): void };

installEventWatchDispatch();

export async function onRequest(context: APIContext, next: MiddlewareNext): Promise<Response> {
  const startedAt = performance.now();
  ensureNodeScheduler();
  const deps = resolveIdentityDeps(context);
  setRuntimeEnv(deps.env);
  const identity = makeIdentity({
    rawPrisma: deps.rawPrisma,
    scopedPrisma: deps.scopedPrisma,
    sessionSecret: deps.sessionSecret,
  });

  return identity.tenantContext.establish(context.request, async () => {
    context.locals.principal = getCurrentPrincipal();
    // A rewrite builds a new Request without the runtime's cf properties, so keep the original's.
    context.locals.requestCf = (context.request as Request & { cf?: Record<string, unknown> }).cf ?? null;
    const cfContext = (context.locals as { cfContext?: CfContext }).cfContext;
    beginRequestAudit({
      actor: requestAuditActor(context.locals.principal ?? null, context.request),
      defer: cfContext ? (task) => cfContext.waitUntil(task) : undefined,
    });

    const host = context.request.headers.get('host');
    const requestUrl = new URL(context.request.url);
    const pathname = requestUrl.pathname;
    const storefrontHost = !isAdminHost(host);
    if (storefrontHost) enableRequestMemo();
    // Applied here rather than per page so imported-HTML pages, funnel steps and error
    // responses are all covered by the one switch. robots.txt sets its own headers.
    let nextAt = 0;
    let nextDoneAt = 0;
    const timedNext = async (rewrite?: string): Promise<Response> => {
      nextAt = performance.now();
      const response = await (rewrite === undefined ? next() : next(rewrite));
      nextDoneAt = performance.now();
      return response;
    };
    // Started now so it runs alongside the page instead of after it.
    const noindexCheck = storefrontHost && pathname !== '/robots.txt'
      ? isNoindexHost(host).catch(() => false)
      : Promise.resolve(false);
    const tagNoindex = async (response: Response): Promise<Response> => {
      if (await noindexCheck) {
        response.headers.set('X-Robots-Tag', NOINDEX_ROBOTS_DIRECTIVE);
      }
      if (nextAt) {
        try {
          response.headers.append(
            'Server-Timing',
            `mw-pre;dur=${(nextAt - startedAt).toFixed(1)}, mw-post;dur=${(performance.now() - nextDoneAt).toFixed(1)}`,
          );
        } catch {
          // Immutable headers (e.g. Response.redirect); timing is best-effort.
        }
      }
      return response;
    };
    if (storefrontHost) {
      const file = await serveDomainFile(context.request, host, pathname);
      if (file) return tagNoindex(file);
    }
    const rewritesToStorefront = storefrontHost && !isPublicStorefrontPath(pathname);
    if (storefrontHost && (rewritesToStorefront || isMaintenanceGatedPath(pathname))) {
      const domain = await findTenantDomain(host).catch(() => null);
      if (domain?.maintenanceEnabled && (await isMaintenanceLocked(domain, context.cookies.get(MAINTENANCE_COOKIE)?.value))) {
        return maintenanceResponse(domain);
      }
    }
    if (rewritesToStorefront) {
      // Storefront hosts serve pages at clean bare-slug URLs (shop.com/landing); route them
      // through the storefront renderer, which 404s only when the page truly does not exist.
      // Preserve the query string so click ids (fbclid/gclid) + utm reach the renderer for attribution.
      const target = pathname === '/' ? '/storefront/' : `/storefront${pathname}`;
      return tagNoindex(await timedNext(`${target}${requestUrl.search}`));
    }

    if (context.request.method === 'GET' && !isSetupExemptPath(pathname)) {
      const setup = await resolveSetupState();
      if (setup.needsSetup) {
        // Fresh install: everything (including /login) funnels into the wizard.
        // Provisioned tenant (account exists): only signed-in users are redirected,
        // so /login stays reachable to authenticate first.
        const gate = setup.needsAccount || (await checkAuth(context)).authenticated;
        if (gate) return context.redirect('/setup', 302);
      }
    }

    if (isExpiredAdminApiSession(context, pathname)) return jsonError('Unauthorized', 401);

    const response = await timedNext();
    recordRequestFallback(context.request.method, pathname, response.status);
    return tagNoindex(response);
  });
}

// An admin session cookie that no longer resolves (idle/absolute expiry, revoked) must read as
// 401 rather than each feature gate's 403, so the admin UI can send the user back to sign in.
function isExpiredAdminApiSession(context: APIContext, pathname: string): boolean {
  return (
    pathname.startsWith('/api/') &&
    !pathname.startsWith('/api/auth/') &&
    !isPublicStorefrontPath(pathname) &&
    !context.locals.principal &&
    context.cookies.has(SESSION_COOKIE)
  );
}

function jsonError(error: string, status: number): Response {
  return new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json' } });
}

function resolveIdentityDeps(_context: APIContext) {
  const env = getRuntimeEnv();
  return {
    env,
    rawPrisma: getBasePrisma(),
    scopedPrisma: getTenantPrisma(),
    sessionSecret: resolveSessionSecret('AUTH_SESSION_SECRET', env),
  };
}
