import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runWithContext } from '@/modules/identity/infra/als-tenant-context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';
import { toTenantId } from '@/modules/shared-kernel/tenant-id';

const h = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  update: vi.fn(),
  canEdit: true,
  audit: [] as Array<Record<string, any>>,
}));

vi.mock('@/lib/audit/snapshot', () => ({
  recordDomainSettings: async (domainId: string, before: Record<string, unknown>, after: Record<string, unknown>, host?: string) =>
    h.audit.push({ domainId, before, after, host }),
}));

vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({
    domain: {
      findFirst: async () => h.row,
      update: async (args: { data: Record<string, unknown> }) => {
        h.update(args);
        return { ...h.row, ...args.data };
      },
    },
  }),
}));
vi.mock('@/lib/auth/password', () => ({
  hashMaintenancePassword: async (s: string) => `hashed:${s}`,
  MAINTENANCE_PASSWORD_MIN: 8,
}));
vi.mock('@/lib/plugins/registry', () => ({
  getPolicyHooks: () => ({ canEditMaintenance: async () => h.canEdit }),
}));

import { PATCH } from '../maintenance';

const TENANT = toTenantId('default');
const principal = {
  kind: 'user' as const,
  userId: 'u1',
  tenantId: TENANT,
  permissions: PermissionSet.of([toFeatureKey('SETTINGS_MAINTENANCE')]),
};

function patch(body: unknown, id = 'd1'): Promise<Response> {
  const ctx = {
    request: new Request(`https://app/api/settings/domains/${id}/maintenance`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    params: { id },
    locals: {},
  } as never;
  return runWithContext({ tenantId: TENANT, principal }, async () => PATCH(ctx));
}

beforeEach(() => {
  h.audit.length = 0;
  vi.clearAllMocks();
  h.canEdit = true;
  h.row = { id: 'd1', host: 'shop.test', maintenanceEnabled: false, maintenanceMessage: null, maintenancePasswordHash: null };
});

describe('PATCH /api/settings/domains/:id/maintenance', () => {
  it('turns maintenance on for that domain only and trims the message', async () => {
    const res = await patch({ enabled: true, message: '  back at 5pm  ' });
    expect(res.status).toBe(200);
    expect(h.update).toHaveBeenCalledWith({ where: { id: 'd1' }, data: { maintenanceEnabled: true, maintenanceMessage: 'back at 5pm' } });
    expect(await res.json()).toEqual({ enabled: true, message: 'back at 5pm', hasPassword: false, canEdit: true });
  });

  it('hashes a new password and clears it on request', async () => {
    expect((await patch({ password: 'long-enough' })).status).toBe(200);
    expect(h.update).toHaveBeenLastCalledWith({ where: { id: 'd1' }, data: { maintenancePasswordHash: 'hashed:long-enough' } });
    expect((await patch({ clearPassword: true })).status).toBe(200);
    expect(h.update).toHaveBeenLastCalledWith({ where: { id: 'd1' }, data: { maintenancePasswordHash: null } });
  });

  it('rejects a short password without writing', async () => {
    const res = await patch({ password: 'short' });
    expect(res.status).toBe(400);
    expect(h.update).not.toHaveBeenCalled();
  });

  it('refuses the toggle when the plan locks it but still saves the message', async () => {
    h.canEdit = false;
    expect((await patch({ enabled: false })).status).toBe(403);
    expect((await patch({ message: 'hi' })).status).toBe(200);
    expect(h.update).toHaveBeenCalledTimes(1);
  });

  it('404s for a domain outside the tenant and 400s on an empty body', async () => {
    expect((await patch({})).status).toBe(400);
    h.row = null;
    expect((await patch({ enabled: true })).status).toBe(404);
  });
});

describe('maintenance audit entry', () => {
  it('records maintenance fields with the password only as set or not', async () => {
    await patch({ enabled: true, message: 'Back soon', password: 'longenough' });
    expect(h.audit).toEqual([
      {
        domainId: 'd1',
        host: 'shop.test',
        before: { 'maintenance.enabled': false, 'maintenance.message': null, 'maintenance.passwordSet': false, 'maintenance.password': null },
        after: { 'maintenance.enabled': true, 'maintenance.message': 'Back soon', 'maintenance.passwordSet': true, 'maintenance.password': 'hashed:longenough' },
      },
    ]);
  });

  it('nothing for a rejected change', async () => {
    h.canEdit = false;
    await patch({ enabled: true });
    expect(h.audit).toEqual([]);
  });
});
