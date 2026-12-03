import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuditEntryInput } from './types';

const h = vi.hoisted(() => ({
  entries: [] as Array<AuditEntryInput & { tenantId: string; actorKind: string }>,
  memberships: new Map<string, string[]>(),
  roles: [
    { id: 'admin-role', name: 'Admin' },
    { id: 'r1', name: 'Editor' },
    { id: 'r2', name: 'Support' },
  ],
}));
vi.mock('./record', async (importOriginal) => {
  const ctx = await import('@/lib/tenant/context');
  return {
    ...(await importOriginal<typeof import('./record')>()),
    recordAudit: (entry: AuditEntryInput) =>
      h.entries.push({ ...entry, tenantId: ctx.getCurrentTenantId(), actorKind: ctx.getAuditActor().kind }),
  };
});
vi.mock('@/lib/rbac/cache', () => ({ invalidateUserRolesCache: async () => {}, invalidateAllPermissionCaches: async () => {} }));
vi.mock('@/lib/db', () => ({
  dbAll: vi.fn(),
  getBasePrisma: () => ({
    role: {
      findUnique: async ({ where }: any) => h.roles.find((r) => r.name === where.tenantId_name.name) ?? null,
      findMany: async ({ where }: any) => h.roles.filter((r) => where.id.in.includes(r.id)),
      create: vi.fn(),
    },
    membership: {
      findUnique: async ({ where }: any) => {
        const roleIds = h.memberships.get(where.tenantId_userId.userId);
        return roleIds ? { roleIds } : null;
      },
      upsert: async ({ where, update }: any) => {
        h.memberships.set(where.tenantId_userId.userId, update.roleIds);
      },
    },
    user: { findUnique: async () => ({ email: 'ann@shop.com' }) },
  }),
}));

import { PrismaPermissionRepository } from '@/lib/rbac/repository';
import { enrollTotp } from '@/lib/auth/user-totp';
import { totpCode } from '@/lib/auth/totp';
import { resetTotp, unlockPages } from '@/cli/page-lock-cli';
import { runWithActor, runWithContext } from '@/lib/tenant/context';

beforeEach(() => {
  h.entries.length = 0;
  h.memberships = new Map([['u2', ['r1']]]);
});

describe('user.roles_changed', () => {
  it('lists the roles added and removed by name', async () => {
    await runWithContext({ tenantId: 't1' }, () => new PrismaPermissionRepository().setUserRoles('u2', ['__admin__', 'r2']));
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({ action: 'user.roles_changed', entityType: 'user', entityId: 'u2', entityLabel: 'ann@shop.com', tenantId: 't1' });
    expect(h.entries[0].changes).toEqual([
      { field: 'roles.Admin', before: false, after: true },
      { field: 'roles.Support', before: false, after: true },
      { field: 'roles.Editor', before: true, after: false },
    ]);
  });

  it('nothing when the roles are the same or the role ids are invalid', async () => {
    const repo = new PrismaPermissionRepository();
    await runWithContext({ tenantId: 't1' }, () => repo.setUserRoles('u2', ['r1']));
    await expect(runWithContext({ tenantId: 't1' }, () => repo.setUserRoles('u2', ['nope']))).rejects.toThrow();
    expect(h.entries).toEqual([]);
  });
});

describe('user.totp_bound', () => {
  const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  it('records the binding, never the secret, and nothing for a wrong code', async () => {
    const db = { userTotp: { findUnique: async () => null, create: vi.fn(), update: vi.fn() } };
    await expect(enrollTotp(db as never, 'u1', SECRET, '000000x')).rejects.toThrow();
    await enrollTotp(db as never, 'u1', SECRET, totpCode(SECRET, Date.now()));
    expect(h.entries).toEqual([expect.objectContaining({ action: 'user.totp_bound', entityType: 'user', entityId: 'u1' })]);
    expect(JSON.stringify(h.entries)).not.toContain(SECRET);
  });
});

describe('CLI commands record as cli in each affected tenant', () => {
  it('totp:reset: user.totp_reset per tenant the user belongs to', async () => {
    const db = {
      user: { findUnique: async () => ({ id: 'u1' }) },
      userTotp: { deleteMany: async () => ({ count: 1 }) },
      membership: { findMany: async () => [{ tenantId: 't1' }, { tenantId: 't2' }] },
    };
    await runWithActor({ kind: 'cli' }, () => resetTotp(db as never, 'a@b.com'));
    expect(h.entries.map((e) => [e.action, e.entityId, e.tenantId, e.actorKind])).toEqual([
      ['user.totp_reset', 'u1', 't1', 'cli'],
      ['user.totp_reset', 'u1', 't2', 'cli'],
    ]);
  });

  it('pages:unlock: page.unlocked per page, in the page tenant', async () => {
    const updateMany = vi.fn(async () => ({ count: 2 }));
    const db = {
      page: {
        findMany: async () => [{ id: 'p1', tenantId: 't1', name: 'LP' }, { id: 'p2', tenantId: 't2', name: 'Checkout' }],
        updateMany,
      },
    };
    expect(await runWithActor({ kind: 'cli' }, () => unlockPages(db as never, { all: true }))).toBe('Unlocked 2 page(s)');
    expect(updateMany).toHaveBeenCalledWith({ where: { id: { in: ['p1', 'p2'] }, lockedAt: { not: null } }, data: { lockedAt: null, lockedById: null } });
    expect(h.entries.map((e) => [e.action, e.entityId, e.tenantId, e.actorKind])).toEqual([
      ['page.unlocked', 'p1', 't1', 'cli'],
      ['page.unlocked', 'p2', 't2', 'cli'],
    ]);
    expect(h.entries[0].context).toEqual({ pageIds: ['p1'] });
  });
});
