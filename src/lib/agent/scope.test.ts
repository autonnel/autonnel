import { describe, it, expect, vi, beforeEach } from 'vitest';

const db = vi.hoisted(() => ({
  inRequestDb: false,
  requestDb: undefined as object | undefined,
  getRequestDb: vi.fn(),
  runWithRequestDb: vi.fn(),
  disposeRequestDb: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  getRequestDb: db.getRequestDb,
  runWithRequestDb: db.runWithRequestDb,
  disposeRequestDb: db.disposeRequestDb,
}));

import { getCurrentPrincipal, getCurrentTenantId, runWithContext } from '@/lib/tenant/context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { captureRequestScope } from './scope';

const principal = { kind: 'user' as const, userId: 'u1', tenantId: 't1', permissions: PermissionSet.of([]) };

beforeEach(() => {
  db.inRequestDb = false;
  db.requestDb = undefined;
  db.getRequestDb.mockReset().mockImplementation(() => db.requestDb);
  db.runWithRequestDb.mockReset().mockImplementation(async (fn: () => Promise<unknown>) => {
    db.inRequestDb = true;
    try {
      return await fn();
    } finally {
      db.inRequestDb = false;
    }
  });
  db.disposeRequestDb.mockReset().mockResolvedValue(undefined);
});

describe('captureRequestScope', () => {
  it('runs fn directly when there is no per-request database client', async () => {
    const runScoped = await runWithContext({ tenantId: 't1', principal }, () => captureRequestScope());
    const seen = await runScoped(async () => db.inRequestDb);
    expect(seen).toBe(false);
    expect(db.runWithRequestDb).not.toHaveBeenCalled();
    expect(db.disposeRequestDb).not.toHaveBeenCalled();
  });

  it('wraps fn in its own request database scope and disposes the client', async () => {
    db.requestDb = {};
    const runScoped = await runWithContext({ tenantId: 't1', principal }, () => captureRequestScope());
    const seen = await runScoped(async () => db.inRequestDb);
    expect(seen).toBe(true);
    expect(db.runWithRequestDb).toHaveBeenCalledTimes(1);
    expect(db.disposeRequestDb).toHaveBeenCalledTimes(1);
  });

  it('disposes the client even when fn throws', async () => {
    db.requestDb = {};
    const runScoped = await runWithContext({ tenantId: 't1', principal }, () => captureRequestScope());
    await expect(runScoped(async () => {
      throw new Error('boom');
    })).rejects.toThrow('boom');
    expect(db.disposeRequestDb).toHaveBeenCalledTimes(1);
  });

  it('restores the captured tenant and principal inside fn', async () => {
    db.requestDb = {};
    const runScoped = await runWithContext({ tenantId: 't1', principal }, () => captureRequestScope());
    const inside = await runWithContext({ tenantId: 'other', principal: null }, () =>
      runScoped(async () => ({ tenantId: getCurrentTenantId(), principal: getCurrentPrincipal() })));
    expect(inside).toEqual({ tenantId: 't1', principal });
  });
});
