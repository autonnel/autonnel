import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  audit: [] as Array<{ action: string; summary: string; tenantId: string }>,
  updateMany: vi.fn(),
  write: vi.fn(),
  users: {} as Record<string, { id: string; email: string; name: string | null; status: string }>,
  members: [] as Array<{ userId: string }>,
}));

vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({
    apiKey: {
      findMany: async () => [{ tenantId: 't1' }],
      updateMany: h.updateMany,
    },
    role: { findFirst: async () => ({ id: 'admin-role' }) },
    membership: {
      findMany: async ({ where }: { where: { roleIds: { has: string } } }) =>
        where.roleIds.has === 'admin-role' ? h.members : [],
      findFirst: async () => ({ id: 'm' }),
    },
    user: {
      findUnique: async ({ where }: { where: { id?: string; email?: string } }) =>
        Object.values(h.users).find((u) => u.id === where.id || u.email === where.email) ?? null,
    },
  }),
}));

vi.mock('@/lib/audit/record', async () => {
  const ctx = await import('@/lib/tenant/context');
  return { recordAudit: (e: { action: string; summary: string }) => h.audit.push({ ...e, tenantId: ctx.getCurrentTenantId() }) };
});

import { runApiKeysAssignOwner, findFirstAdmin } from './api-keys-assign-owner';

beforeEach(() => {
  h.updateMany.mockReset().mockResolvedValue({ count: 4 });
  h.audit.length = 0;
  h.write.mockReset();
  vi.spyOn(process.stdout, 'write').mockImplementation(h.write);
  h.users = {
    gone: { id: 'gone', email: 'gone@x.io', name: null, status: 'deactivated' },
    first: { id: 'first', email: 'first@x.io', name: 'First Admin', status: 'active' },
    other: { id: 'other', email: 'other@x.io', name: null, status: 'active' },
  };
  h.members = [{ userId: 'gone' }, { userId: 'first' }];
});

describe('api-keys:assign-owner', () => {
  it('picks the earliest active Admin, skipping deactivated users', async () => {
    expect(await findFirstAdmin('t1')).toEqual({ id: 'first', label: 'First Admin' });
  });

  it('assigns only ownerless keys and reports the count', async () => {
    await runApiKeysAssignOwner([]);
    expect(h.updateMany).toHaveBeenCalledWith({ where: { tenantId: 't1', userId: null }, data: { userId: 'first' } });
    expect(h.write).toHaveBeenCalledWith('tenant t1: 4 API key(s) assigned to First Admin\n');
    expect(h.audit).toEqual([
      expect.objectContaining({ action: 'api_key.owner_assigned', tenantId: 't1', summary: 'Assigned 4 API key(s) without an owner to First Admin' }),
    ]);
  });

  it('--email assigns to that member instead', async () => {
    await runApiKeysAssignOwner(['--email', 'Other@x.io']);
    expect(h.updateMany).toHaveBeenCalledWith({ where: { tenantId: 't1', userId: null }, data: { userId: 'other' } });
  });
});
