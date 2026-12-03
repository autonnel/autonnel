import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Audit rows are covered by the *.audit tests; here they would only hit the dummy test database.
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: () => undefined,
}));
import { onRequest } from './middleware';
import { getCurrentTenantId } from '@/modules/identity/infra/als-tenant-context';
import { DEFAULT_TENANT } from '@/modules/shared-kernel/tenant-id';
import { createMaintenanceUnlockToken } from '@/lib/auth/maintenance-unlock-token';
import { getAuditActor, getAuditDefer, markSemanticAudit, semanticAuditWritten } from '@/lib/tenant/context';

const domainState = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));
vi.mock('@/lib/branding/domain-identity', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  findTenantDomain: async () => domainState.current,
}));

// undici drops a Host header passed to Request, so attach it after construction.
function apiCtx(path: string, sessionCookie = false): any {
  const request = new Request(`https://admin.example.com${path}`, { method: 'POST' });
  Object.defineProperty(request, 'headers', { value: new Headers({ host: 'admin.example.com' }) });
  return {
    request,
    locals: {},
    cookies: { has: (name: string) => sessionCookie && name === 'autonnel_session' },
  };
}

describe('AstroAuthMiddleware', () => {
  it('runs the downstream handler inside an ALS context with a resolved tenantId', async () => {
    let observedTenant: string | undefined;
    const next = vi.fn(async () => {
      observedTenant = getCurrentTenantId();
      return new Response('ok');
    });
    const ctx: any = {
      request: new Request('https://shop.example.com/overview'),
      locals: {},
    };
    const res = await onRequest(ctx, next);
    expect(res.status).toBe(200);
    expect(observedTenant).toBe(DEFAULT_TENANT);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('exposes the resolved principal on locals (null when unauthenticated)', async () => {
    const ctx: any = {
      request: new Request('https://shop.example.com/overview'),
      locals: {},
    };
    await onRequest(ctx, vi.fn(async () => new Response('ok')));
    expect(ctx.locals.principal).toBeNull();
  });

  it('rewrites bare-slug paths on a storefront host to the storefront renderer', async () => {
    const prev = process.env.ADMIN_DOMAIN;
    process.env.ADMIN_DOMAIN = 'admin.example.com';
    try {
      let rewrittenTo: string | undefined;
      const next = vi.fn(async (path?: string | URL | Request) => {
        rewrittenTo = typeof path === 'string' ? path : undefined;
        return new Response('ok');
      });
      const ctx: any = {
        request: new Request('https://shop.example.com/special-offer'),
        locals: {},
      };
      await onRequest(ctx, next);
      expect(rewrittenTo).toBe('/storefront/special-offer');
    } finally {
      process.env.ADMIN_DOMAIN = prev;
    }
  });

  it('binds the CF runtime env and keeps cfContext on locals for the waitUntil adapter', async () => {
    const cfContext = { waitUntil: vi.fn() };
    const ctx: any = {
      request: new Request('https://x/'),
      locals: { cfContext, runtime: { env: { AUTH_SESSION_SECRET: 's' } } },
    };
    await onRequest(ctx, vi.fn(async () => new Response('ok')));
    expect(ctx.locals.cfContext).toBe(cfContext);
  });

  it('starts the request audit context: actor, a fresh semantic flag and waitUntil as the defer hook', async () => {
    const cfContext = { waitUntil: vi.fn() };
    const seen: any = {};
    const ctx: any = { request: new Request('https://x/api/cron/postbacks', { method: 'POST' }), locals: { cfContext } };
    await onRequest(ctx, vi.fn(async () => {
      seen.actor = getAuditActor();
      seen.before = semanticAuditWritten();
      markSemanticAudit();
      seen.after = semanticAuditWritten();
      const task = Promise.resolve();
      getAuditDefer()?.(task);
      seen.task = task;
      return new Response('ok');
    }));
    expect(seen.actor).toMatchObject({ kind: 'cron', requestPath: '/api/cron/postbacks' });
    expect(seen.before).toBe(false);
    expect(seen.after).toBe(true);
    expect(cfContext.waitUntil).toHaveBeenCalledWith(seen.task);
  });

  it('uses the system actor for unauthenticated requests', async () => {
    let actor: any;
    await onRequest({ request: new Request('https://shop.example.com/overview'), locals: {} } as any, vi.fn(async () => {
      actor = getAuditActor();
      return new Response('ok');
    }));
    expect(actor).toMatchObject({ kind: 'system', requestPath: '/overview' });
  });

  describe('expired admin session on API routes', () => {
    const prevAdminDomain = process.env.ADMIN_DOMAIN;
    beforeEach(() => {
      process.env.ADMIN_DOMAIN = 'admin.example.com';
    });
    afterEach(() => {
      process.env.ADMIN_DOMAIN = prevAdminDomain;
    });

    it('answers 401 without running the handler when the session cookie no longer resolves', async () => {
      const next = vi.fn(async () => new Response('{}', { status: 403 }));
      const res = await onRequest(apiCtx('/api/page/p1/import-html', true), next);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'Unauthorized' });
      expect(next).not.toHaveBeenCalled();
    });

    it('leaves requests without a session cookie to the route', async () => {
      const res = await onRequest(apiCtx('/api/page'), vi.fn(async () => new Response('{}', { status: 403 })));
      expect(res.status).toBe(403);
    });

    it('leaves public storefront and auth APIs alone for a stale cookie', async () => {
      for (const path of ['/api/shop/cart', '/api/checkout/session', '/api/auth/logout']) {
        const next = vi.fn(async () => new Response('ok'));
        const res = await onRequest(apiCtx(path, true), next);
        expect(res.status).toBe(200);
        expect(next).toHaveBeenCalledTimes(1);
      }
    });
  });

  describe('per-domain maintenance', () => {
    const prevAdminDomain = process.env.ADMIN_DOMAIN;
    beforeEach(() => {
      process.env.ADMIN_DOMAIN = 'admin.example.com';
    });
    afterEach(() => {
      process.env.ADMIN_DOMAIN = prevAdminDomain;
      domainState.current = null;
    });

    async function visit(path: string, cookie?: string) {
      let rewrittenTo: string | undefined;
      const next = vi.fn(async (target?: string | URL | Request) => {
        rewrittenTo = typeof target === 'string' ? target : undefined;
        return new Response('ok');
      });
      const ctx: any = {
        request: new Request(`https://shop.example.com${path}`),
        locals: {},
        cookies: { get: (name: string) => (cookie && name === 'maintenance_pass' ? { value: cookie } : undefined), has: () => false },
      };
      const res = await onRequest(ctx, next);
      return res.status === 503 ? `503:${await res.text()}` : rewrittenTo;
    }

    it('serves the maintenance page for storefront pages on a domain in maintenance', async () => {
      domainState.current = { maintenanceEnabled: true, maintenanceMessage: 'Back <b>soon</b>', maintenancePasswordHash: null };
      for (const path of ['/special-offer', '/', '/n/f1/step', '/storefront/special-offer']) {
        const result = await visit(path);
        expect(result).toMatch(/^503:/);
        expect(result).toContain('Back &lt;b&gt;soon&lt;/b&gt;');
        expect(result).not.toContain('name="password"');
      }
    });

    it('leaves APIs and assets reachable so the unlock form and webhooks keep working', async () => {
      domainState.current = { maintenanceEnabled: true, maintenancePasswordHash: null };
      expect(await visit('/api/shop/maintenance-unlock')).toBeUndefined();
      expect(await visit('/_astro/app.js')).toBeUndefined();
    });

    it('lets a visitor holding the unlock cookie for the current password through', async () => {
      const hash = '$2a$10$current';
      domainState.current = { maintenanceEnabled: true, maintenancePasswordHash: hash };
      expect(await visit('/special-offer', await createMaintenanceUnlockToken(hash))).toBe('/storefront/special-offer');
      const stale = await visit('/special-offer', await createMaintenanceUnlockToken('$2a$10$old'));
      expect(stale).toMatch(/^503:/);
      expect(stale).toContain('name="password"');
    });

    it('serves pages normally when the domain is not in maintenance', async () => {
      domainState.current = { maintenanceEnabled: false, maintenancePasswordHash: null };
      expect(await visit('/special-offer')).toBe('/storefront/special-offer');
    });
  });
});
