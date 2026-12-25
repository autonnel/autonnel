import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runWithContext } from '@/modules/identity/infra/als-tenant-context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';
import { toTenantId } from '@/modules/shared-kernel/tenant-id';

const h = vi.hoisted(() => ({
  members: new Map<string, { code: string | null }>(),
  audits: [] as Array<{ action: string; entityId?: string | null; changes?: unknown }>,
}));
vi.mock('@/lib/audit/record', async (orig) => ({
  ...(await orig<typeof import('@/lib/audit/record')>()),
  recordAudit: (e: (typeof h.audits)[number]) => h.audits.push(e),
}));
vi.mock('@/lib/db', () => ({
  dbAll: vi.fn(),
  getBasePrisma: () => ({
    membership: {
      findUnique: async ({ where }: any) => h.members.get(where.tenantId_userId.userId) ?? null,
      update: async ({ where, data }: any) => {
        const { userId } = where.tenantId_userId;
        if (data.code && [...h.members].some(([id, m]) => id !== userId && m.code === data.code)) throw Object.assign(new Error('unique'), { code: 'P2002' });
        h.members.set(userId, { code: data.code });
      },
    },
    user: { findUnique: async () => ({ email: 'ann@shop.com' }) },
  }),
}));

import { PUT } from './code';
import { getPermissionRepository } from '@/lib/rbac/repository';

const tenantId = toTenantId('default');
async function put(userId: string, body: unknown, features = ['SETTINGS_USERS']) {
  const principal = { kind: 'user' as const, userId: 'admin', tenantId, permissions: PermissionSet.of(features.map(toFeatureKey)) };
  const request = new Request('https://x/api', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const res = await runWithContext({ tenantId, principal }, async () => PUT({ request, params: { userId }, locals: {} } as never));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

beforeEach(() => {
  h.members = new Map([['u1', { code: null }], ['u2', { code: 'LS02' }]]);
  h.audits.length = 0;
});

describe('PUT /api/permissions/users/:userId/code', () => {
  it('stores the code in upper case, reads it back and records the change', async () => {
    expect(await put('u1', { code: ' zs01 ' })).toEqual({ status: 200, body: { success: true, userId: 'u1', code: 'ZS01' } });
    expect(await runWithContext({ tenantId } as never, () => getPermissionRepository().getUserCode('u1'))).toBe('ZS01');
    expect(h.audits).toEqual([expect.objectContaining({ action: 'user.code_changed', entityId: 'u1', changes: [{ field: 'code', before: null, after: 'ZS01' }] })]);
  });

  it('clears the code, and records nothing when it is unchanged', async () => {
    expect((await put('u2', { code: 'LS02' })).status).toBe(200);
    expect(h.audits).toEqual([]);
    expect((await put('u2', { code: '' })).body.code).toBeNull();
    expect(h.members.get('u2')).toEqual({ code: null });
  });

  it('rejects a taken code, a bad format, an unknown user and a caller without Settings: Users', async () => {
    expect((await put('u1', { code: 'LS02' })).status).toBe(409);
    for (const code of ['A', 'ABCDEFGHIJK', 'A-1', 5]) expect((await put('u1', { code })).status).toBe(400);
    expect((await put('nobody', { code: 'AB' })).status).toBe(404);
    expect((await put('u1', { code: 'AB' }, ['PERMISSIONS'])).status).toBe(403);
    expect(h.members.get('u1')).toEqual({ code: null });
    expect(h.audits).toEqual([]);
  });
});
