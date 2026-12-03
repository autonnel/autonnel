import { describe, it, expect, vi } from 'vitest';

const { repairDefaults, tenantDb } = vi.hoisted(() => ({
  repairDefaults: vi.fn(async () => 2),
  tenantDb: { tag: 'tenant' },
}));

vi.mock('@/lib/db', () => ({ getBasePrisma: () => ({}) }));
vi.mock('@/lib/config/get-config', () => ({ getConfig: vi.fn(), setConfig: vi.fn() }));
vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({ getTenantPrisma: () => tenantDb }));
vi.mock('@/modules/authoring/infra/prisma/page-domain-repository', () => ({
  PrismaPageDomainRepository: class {
    constructor(
      readonly db: unknown,
      readonly tenantId: string,
    ) {
      expect(db).toBe(tenantDb);
    }
    repairDefaults = repairDefaults;
  },
}));

import { runWithTenant } from '@/lib/tenant/context';
import { makePageDefaultBackfillDeps } from './make-page-domain-backfill';

describe('makePageDefaultBackfillDeps.repairDefaults', () => {
  it('repairs through the tenant client inside the matching tenant context', async () => {
    expect(await runWithTenant('t1', () => makePageDefaultBackfillDeps('t1').repairDefaults())).toBe(2);
  });

  it('refuses to run without the matching tenant context', async () => {
    await expect(makePageDefaultBackfillDeps('t1').repairDefaults()).rejects.toThrow(/tenant context t1, got none/);
    await expect(runWithTenant('t2', () => makePageDefaultBackfillDeps('t1').repairDefaults())).rejects.toThrow(/got t2/);
    expect(repairDefaults).toHaveBeenCalledTimes(1);
  });
});
