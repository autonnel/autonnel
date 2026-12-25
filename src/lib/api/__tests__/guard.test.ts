import { describe, it, expect, beforeEach, vi } from 'vitest';
import { z } from 'zod';

const { mocks } = vi.hoisted(() => ({
  mocks: {
    checkAuth: vi.fn(),
    userHasFeature: vi.fn(),
    canAccessPermissionsPageAsync: vi.fn(),
    validateApiToken: vi.fn(),
    getCurrentTenantId: vi.fn(() => 'default'),
    getCurrentPrincipal: vi.fn((): unknown => null),
    getConfig: vi.fn(async (_key: string): Promise<unknown> => null),
    readEnv: vi.fn((_key: string) => undefined as string | undefined),
  },
}));

vi.mock('@/lib/auth/middleware', () => ({
  checkAuth: mocks.checkAuth,
}));
vi.mock('@/lib/rbac', () => ({
  userHasFeature: mocks.userHasFeature,
  canAccessPermissionsPageAsync: mocks.canAccessPermissionsPageAsync,
  FEATURES: { PERMISSIONS: 'PERMISSIONS', ORDERS: 'ORDERS' },
}));
vi.mock('@/lib/auth/apiAuth', () => ({
  validateApiToken: mocks.validateApiToken,
  createUnauthorizedResponse: (error: string) =>
    new Response(
      JSON.stringify({
        error: { message: error, type: 'authentication_error', code: 'invalid_api_key' },
      }),
      {
        status: 401,
        headers: { 'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer' },
      },
    ),
}));
vi.mock('@/lib/tenant/context', () => ({
  getCurrentTenantId: mocks.getCurrentTenantId,
  getCurrentPrincipal: mocks.getCurrentPrincipal,
}));
vi.mock('@/lib/config/get-config', () => ({ getConfig: mocks.getConfig }));
vi.mock('@/lib/runtime/env', () => ({
  readEnv: mocks.readEnv,
}));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    child: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
  }),
}));

import { apiGuard, json, apiError } from '@/lib/api/guard';
import { withAuth, jsonError as legacyJsonError } from '@/lib/api-helpers';
import { FEATURES } from '@/lib/rbac/config';

function buildCtx(opts: {
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  params?: Record<string, string | undefined>;
} = {}): any {
  const url = opts.url ?? 'http://localhost/api/test';
  const headers = new Headers(opts.headers ?? {});
  const init: RequestInit = { method: opts.method ?? 'GET', headers };
  if (opts.body !== undefined) {
    init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
  }
  const request = new Request(url, init);
  return { request, params: opts.params ?? {}, cookies: { get: () => undefined } };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCurrentTenantId.mockReturnValue('default');
  mocks.getCurrentPrincipal.mockReturnValue(null);
  mocks.readEnv.mockReturnValue(undefined);
  mocks.getConfig.mockResolvedValue(null);
});

describe('apiGuard with the REST API switched off', () => {
  const V1 = 'http://localhost/api/v1.1/things';
  const handler = vi.fn(async () => json({ ok: true }));
  const key = (features: string[]) => ({ kind: 'apiClient', userId: 'u1', writeAccess: true, permissions: { has: (f: string) => features.includes(f) } });
  const call = (opts: object, url = V1) => apiGuard({ auth: 'externalApi', ...opts }, handler)(buildCtx({ url }));
  beforeEach(() => mocks.getConfig.mockResolvedValue({ mcpEnabled: true, restEnabled: false }));

  it('answers 403 rest_disabled on /api/v1.1 with and without a feature', async () => {
    mocks.getCurrentPrincipal.mockReturnValue(key(['ORDERS']));
    mocks.validateApiToken.mockResolvedValue({ valid: true, userId: 'u1', writeAccess: true });
    for (const opts of [{ feature: 'ORDERS' }, {}]) {
      const res = (await call(opts)) as Response;
      expect(res.status).toBe(403);
      const { error } = (await res.json()) as any;
      expect(error).toMatchObject({ code: 'rest_disabled', message: expect.stringContaining('http://localhost/api/mcp') });
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it('still answers 401 without a valid key', async () => {
    expect(((await call({ feature: 'ORDERS' })) as Response).status).toBe(401);
  });

  it('leaves other paths, and everything while REST is on, alone', async () => {
    mocks.getCurrentPrincipal.mockReturnValue(key(['ORDERS']));
    expect(((await call({ feature: 'ORDERS' }, 'http://localhost/api/other')) as Response).status).toBe(200);
    mocks.getConfig.mockResolvedValue(null);
    expect(((await call({ feature: 'ORDERS' })) as Response).status).toBe(200);
  });
});

describe('apiGuard — session auth', () => {
  it('returns 401 with WWW-Authenticate when not authenticated', async () => {
    mocks.checkAuth.mockResolvedValue({ authenticated: false, user: null });
    const route = apiGuard({ auth: 'session' }, async () => json({ ok: true }));
    const res = await route(buildCtx());
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toBe('Bearer');
    const body = (await res.json()) as any;
    expect(body.error.code).toBe('unauthorized');
    expect(body.error.type).toBe('authentication_error');
  });

  it('returns 403 when feature is missing', async () => {
    mocks.checkAuth.mockResolvedValue({
      authenticated: true,
      user: { id: 'u1', providerId: 'p1', email: 'a@b', name: null, avatar: null },
    });
    mocks.userHasFeature.mockResolvedValue(false);
    mocks.canAccessPermissionsPageAsync.mockResolvedValue(false);
    const route = apiGuard(
      { auth: 'session', feature: 'ORDERS' as never },
      async () => json({ ok: true }),
    );
    const res = await route(buildCtx());
    expect(res.status).toBe(403);
    const body = (await res.json()) as any;
    expect(body.error.code).toBe('forbidden');
    expect(body.error.type).toBe('permission_error');
  });

  it('passes user + tenantId to handler on happy path', async () => {
    mocks.checkAuth.mockResolvedValue({
      authenticated: true,
      user: { id: 'u1', providerId: 'p1', email: 'a@b', name: null, avatar: null },
    });
    mocks.userHasFeature.mockResolvedValue(true);
    mocks.getCurrentTenantId.mockReturnValue('acme');

    let captured: any = null;
    const route = apiGuard(
      { auth: 'session', feature: 'ORDERS' as never },
      async (ctx) => {
        captured = ctx;
        return json({ ok: true });
      },
    );
    const res = await route(buildCtx());
    expect(res.status).toBe(200);
    expect(captured.user.id).toBe('u1');
    expect(captured.tenantId).toBe('acme');
  });
});

describe('apiGuard — externalApi auth', () => {
  it('returns 401 on invalid key', async () => {
    mocks.validateApiToken.mockResolvedValue({ valid: false, error: 'Invalid token' });
    const route = apiGuard({ auth: 'externalApi' }, async () => json({ ok: true }));
    const res = await route(buildCtx({ headers: { Authorization: 'Bearer x' } }));
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toBe('Bearer');
  });

  it('returns 403 when writeAccess required but key is read-only', async () => {
    mocks.validateApiToken.mockResolvedValue({
      valid: true,
      userId: 'u1',
      writeAccess: false,
    });
    const route = apiGuard(
      { auth: 'externalApi', writeAccess: true },
      async () => json({ ok: true }),
    );
    const res = await route(buildCtx({ headers: { Authorization: 'Bearer x' } }));
    expect(res.status).toBe(403);
    const body = (await res.json()) as any;
    expect(body.error.code).toBe('write_access_denied');
    expect(body.error.type).toBe('permission_error');
  });

  it('passes apiKey context to handler when valid', async () => {
    mocks.validateApiToken.mockResolvedValue({
      valid: true,
      userId: 'u1',
      writeAccess: true,
    });
    let captured: any = null;
    const route = apiGuard({ auth: 'externalApi' }, async (ctx) => {
      captured = ctx;
      return json({ ok: true });
    });
    const res = await route(buildCtx({ headers: { Authorization: 'Bearer x' } }));
    expect(res.status).toBe(200);
    expect(captured.apiKey).toEqual({ userId: 'u1', writeAccess: true });
  });
});

describe('apiGuard — cron auth', () => {
  it('returns 401 when key is missing', async () => {
    const route = apiGuard({ auth: 'cron' }, async () => json({ ok: true }));
    const res = await route(buildCtx());
    expect(res.status).toBe(401);
  });

  it('invokes handler when key matches', async () => {
    mocks.readEnv.mockImplementationOnce((k: string) =>
      k === 'CRON_KEY' ? 'test-cron-secret' : undefined,
    );
    let called = false;
    const route = apiGuard({ auth: 'cron' }, async () => {
      called = true;
      return json({ ok: true });
    });
    const res = await route(
      buildCtx({ url: 'http://localhost/api/cron?key=test-cron-secret' }),
    );
    expect(res.status).toBe(200);
    expect(called).toBe(true);
  });

  it('returns 401 when CRON_KEY env is unset even if request supplies a key', async () => {
    const route = apiGuard({ auth: 'cron' }, async () => json({ ok: true }));
    const res = await route(
      buildCtx({ url: 'http://localhost/api/cron?key=any-value' }),
    );
    expect(res.status).toBe(401);
  });
});

describe('apiGuard — public', () => {
  it('always invokes handler', async () => {
    let called = false;
    const route = apiGuard({ auth: 'public' }, async () => {
      called = true;
      return json({ ok: true });
    });
    const res = await route(buildCtx());
    expect(res.status).toBe(200);
    expect(called).toBe(true);
  });
});

describe('apiGuard — tenant required', () => {
  it('returns 500 with tenant_unresolved when tenant cannot be resolved', async () => {
    mocks.getCurrentTenantId.mockReturnValue('');
    const route = apiGuard(
      { auth: 'public', tenant: 'required' },
      async () => json({ ok: true }),
    );
    const res = await route(buildCtx());
    expect(res.status).toBe(500);
    const body = (await res.json()) as any;
    expect(body.error.code).toBe('tenant_unresolved');
  });
});

describe('apiGuard — bodySchema validation', () => {
  const schema = z.object({ name: z.string().min(1) });

  it('returns 422 with details on invalid body', async () => {
    const route = apiGuard(
      { auth: 'public', bodySchema: schema },
      async () => json({ ok: true }),
    );
    const res = await route(
      buildCtx({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: { name: '' },
      }),
    );
    expect(res.status).toBe(422);
    const body = (await res.json()) as any;
    expect(body.error.code).toBe('validation_error');
    expect(body.error.type).toBe('validation_error');
    expect(Array.isArray(body.error.details)).toBe(true);
  });

  it('passes parsed body to handler when valid', async () => {
    let captured: any = null;
    const route = apiGuard(
      { auth: 'public', bodySchema: schema },
      async (ctx) => {
        captured = ctx.body;
        return json({ ok: true });
      },
    );
    const res = await route(
      buildCtx({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: { name: 'foo' },
      }),
    );
    expect(res.status).toBe(200);
    expect(captured).toEqual({ name: 'foo' });
  });
});

describe('apiError presets', () => {
  it('NOT_FOUND returns 404 with correct shape', async () => {
    const res = apiError.NOT_FOUND('Funnel');
    expect(res.status).toBe(404);
    const body = (await res.json()) as any;
    expect(body).toEqual({
      error: { code: 'not_found', message: 'Funnel not found', type: 'api_error' },
    });
  });

  it('BAD_REQUEST returns 400', async () => {
    const res = apiError.BAD_REQUEST('bad input');
    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.error.code).toBe('bad_request');
    expect(body.error.message).toBe('bad input');
  });

  it('UNAUTHORIZED returns 401 with WWW-Authenticate', async () => {
    const res = apiError.UNAUTHORIZED();
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toBe('Bearer');
    const body = (await res.json()) as any;
    expect(body.error.code).toBe('unauthorized');
    expect(body.error.type).toBe('authentication_error');
  });

  it('FORBIDDEN returns 403', async () => {
    const res = apiError.FORBIDDEN();
    expect(res.status).toBe(403);
    const body = (await res.json()) as any;
    expect(body.error.code).toBe('forbidden');
    expect(body.error.type).toBe('permission_error');
  });

  it('CONFLICT returns 409', async () => {
    const res = apiError.CONFLICT('already exists');
    expect(res.status).toBe(409);
    const body = (await res.json()) as any;
    expect(body.error.code).toBe('conflict');
  });

  it('fromException hides stack in production', async () => {
    mocks.readEnv.mockImplementation(
      ((k: string) => (k === 'NODE_ENV' ? 'production' : undefined)) as any,
    );
    const res = apiError.fromException(new Error('db blew up'));
    expect(res.status).toBe(500);
    const body = (await res.json()) as any;
    expect(body.error.message).toBe('Internal server error');
    expect(body.error.details).toBeUndefined();
  });

  it('fromException includes stack in dev', async () => {
    mocks.readEnv.mockReturnValue(undefined);
    const res = apiError.fromException(new Error('db blew up'));
    expect(res.status).toBe(500);
    const body = (await res.json()) as any;
    expect(body.error.message).toBe('db blew up');
    expect(body.error.details).toMatchObject({ name: 'Error' });
    expect(body.error.details.stack).toBeTruthy();
  });
});

describe('Backwards compatibility — legacy helpers preserve old shape', () => {
  it('legacy withAuth 401 still returns { error: string }', async () => {
    mocks.checkAuth.mockResolvedValue({ authenticated: false, user: null });
    const route = withAuth('ORDERS' as never, async () => legacyJsonError('ok', 200));
    const res = await route(buildCtx());
    expect(res.status).toBe(401);
    const body = (await res.json()) as any;
    expect(body).toEqual({ error: 'Unauthorized' });
    // legacy path intentionally does NOT add WWW-Authenticate
    expect(res.headers.get('WWW-Authenticate')).toBeNull();
  });

  // The legacy authenticateExternalApi / requireWriteAccess helpers were deleted: they
  // authenticated a key WITHOUT resolving its feature grants. Their replacement lives in
  // @/composition/external-auth and is covered by v1.1/external-api-authz.test.ts.

  const keyPrincipal = (keys: string[], writeAccess = true) => ({
    kind: 'apiClient', apiKeyId: 'key1', userId: 'k1', tenantId: 'default', writeAccess,
    permissions: { has: (k: string) => keys.includes(k) },
  });

  it('apiGuard externalApi + feature checks the key principal and never trusts validateApiToken alone', async () => {
    mocks.validateApiToken.mockResolvedValue({ valid: true, userId: 'k1', writeAccess: true });
    const route = apiGuard({ auth: 'externalApi', feature: FEATURES.ORDERS, tenant: 'none' }, async (ctx) => json({ apiKey: ctx.apiKey }));
    // No key principal (path that does not accept API keys): refused even with a valid token.
    expect((await route(buildCtx({ headers: { Authorization: 'Bearer x' } }))).status).toBe(401);
    // A session user is not an API key.
    mocks.getCurrentPrincipal.mockReturnValue({ kind: 'user', userId: 'u1', tenantId: 'default', permissions: { has: () => true } });
    expect((await route(buildCtx())).status).toBe(401);
    // Key without the grant (owner lacks it or the key's ceiling excludes it).
    mocks.getCurrentPrincipal.mockReturnValue(keyPrincipal(['PAGES']));
    expect((await route(buildCtx({ headers: { Authorization: 'Bearer x' } }))).status).toBe(403);
    mocks.getCurrentPrincipal.mockReturnValue(keyPrincipal(['ORDERS']));
    const ok = await route(buildCtx({ headers: { Authorization: 'Bearer x' } }));
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as any).apiKey).toEqual({ userId: 'k1', writeAccess: true });
    expect(mocks.validateApiToken).not.toHaveBeenCalled();
  });

  it('apiGuard externalApi + feature maps plugin feature ids and still enforces writeAccess', async () => {
    const route = apiGuard({ auth: 'externalApi', feature: 'paypal-token.read', writeAccess: true, tenant: 'none' }, async () => json({ ok: true }));
    mocks.getCurrentPrincipal.mockReturnValue(keyPrincipal(['PAYPAL_TOKEN_READ'], false));
    const denied = await route(buildCtx());
    expect(denied.status).toBe(403);
    expect(((await denied.json()) as any).error.code).toBe('write_access_denied');
    mocks.getCurrentPrincipal.mockReturnValue(keyPrincipal(['PAYPAL_TOKEN_READ']));
    expect((await route(buildCtx())).status).toBe(200);
  });

  it('apiGuard externalApi without a feature still works', async () => {
    mocks.validateApiToken.mockResolvedValue({ valid: true, userId: 'k1', writeAccess: true });
    const route = apiGuard({ auth: 'externalApi', tenant: 'none' }, async () => json({ ok: true }));
    const res = await route(buildCtx({ headers: { Authorization: 'Bearer x' } }));
    expect(res.status).toBe(200);
  });
});
