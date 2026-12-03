import { describe, it, expect, vi, beforeEach } from 'vitest';

// Audit rows are covered by the *.audit tests; here they would only hit the dummy test database.
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: () => undefined,
}));

let principal: unknown = null;
const { lockPage, unlockPage } = vi.hoisted(() => ({
  lockPage: vi.fn(async (..._a: unknown[]) => ({ lockedAt: new Date('2026-12-01T00:00:00Z') })),
  unlockPage: vi.fn(async (..._a: unknown[]) => {}),
}));

vi.mock('@/modules/identity/application/principal-resolution', () => {
  class ForbiddenError extends Error {}
  return {
    requireFeature: (key: string) => {
      const perms = (principal as { permissions?: Set<string> } | null)?.permissions;
      if (!perms?.has(key)) throw new ForbiddenError(key);
    },
    getPrincipal: () => principal,
    ForbiddenError,
  };
});
vi.mock('@/modules/identity/domain/feature-key', () => ({ toFeatureKey: (k: string) => k }));
vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({ getTenantPrisma: () => ({ page: {} }) }));
vi.mock('@/lib/db', () => ({ getBasePrisma: () => ({ userTotp: {}, user: {} }) }));
vi.mock('@/lib/pages/page-lock-service', async (orig) => ({
  ...(await orig<typeof import('@/lib/pages/page-lock-service')>()),
  lockPage,
  unlockPage,
}));

import { POST as LOCK } from './[pageId]/lock';
import { POST as UNLOCK } from './[pageId]/unlock';
import { TotpError } from '@/lib/auth/user-totp';

const ctx = (body?: unknown, extra: Record<string, string> = {}) =>
  ({
    request: new Request('https://h/api/page/p1/lock', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    url: new URL('https://h/api/page/p1/lock'),
    params: { pageId: 'p1' },
    locals: {},
  }) as never;

const user = (perms: string[]) => ({ kind: 'user', userId: 'u1', tenantId: 't', permissions: new Set(perms) });
const apiClient = (perms: string[]) => ({ kind: 'apiClient', apiKeyId: 'k1', tenantId: 't', permissions: new Set(perms), writeAccess: true });

beforeEach(() => {
  vi.clearAllMocks();
});

describe('page lock routes', () => {
  it('reject an API key even when it holds PAGES_LOCK', async () => {
    principal = apiClient(['PAGES', 'PAGES_LOCK']);
    expect(((await LOCK(ctx())) as Response).status).toBe(403);
    expect(((await UNLOCK(ctx({ code: '123456' }))) as Response).status).toBe(403);
    expect(lockPage).not.toHaveBeenCalled();
    expect(unlockPage).not.toHaveBeenCalled();
  });

  it('reject a request carrying a Bearer token even with a session user', async () => {
    principal = user(['PAGES', 'PAGES_LOCK']);
    expect(((await LOCK(ctx(undefined, { authorization: 'Bearer ak_x' }))) as Response).status).toBe(403);
    expect(((await UNLOCK(ctx({ code: '123456' }, { authorization: 'Bearer ak_x' }))) as Response).status).toBe(403);
    expect(lockPage).not.toHaveBeenCalled();
  });

  it('reject a user without PAGES_LOCK', async () => {
    principal = user(['PAGES']);
    expect(((await LOCK(ctx())) as Response).status).toBe(403);
  });

  it('lock a page for a user with PAGES_LOCK', async () => {
    principal = user(['PAGES', 'PAGES_LOCK']);
    const res = (await LOCK(ctx())) as Response;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ lockedAt: '2026-12-01T00:00:00.000Z' });
    expect(lockPage).toHaveBeenCalledWith(expect.anything(), 'p1', 'u1');
  });

  it('report a wrong unlock code as 400 with its code', async () => {
    principal = user(['PAGES', 'PAGES_LOCK']);
    unlockPage.mockRejectedValueOnce(new TotpError('INVALID_CODE', 'Invalid code.'));
    const res = (await UNLOCK(ctx({ code: '000000' }))) as Response;
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Invalid code.', code: 'INVALID_CODE' });
  });
});
