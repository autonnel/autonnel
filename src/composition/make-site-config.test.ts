import { describe, it, expect, vi, beforeEach } from 'vitest';

// Audit rows are covered by the *.audit tests; here they would only hit the dummy test database.
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: () => undefined,
}));
vi.mock('@/lib/audit/snapshot', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/snapshot')>()),
  auditPagesBefore: async (pageIds: string[]) => ({ pageIds }),
  auditFunnelBefore: async () => ({ name: null, pageIds: [] }),
  auditDomainBefore: async () => ({ host: null, pageIds: [] }),
  recordDomainAudit: async () => undefined,
  recordDomainSettings: async () => undefined,
}));

const { invalidateTenantStorefrontCaches, calls, repairDefaults, backfillPageDefaultDomains, domainCount } = vi.hoisted(() => {
  const calls: string[] = [];
  return {
    calls,
    domainCount: { n: 1 },
    invalidateTenantStorefrontCaches: vi.fn(async () => {
      calls.push('invalidate');
    }),
    repairDefaults: vi.fn(async () => {
      calls.push('repair');
      return 1;
    }),
    backfillPageDefaultDomains: vi.fn(async () => {
      calls.push('default-backfill');
      return { updated: 0, skipped: null };
    }),
  };
});

vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({ getTenantPrisma: () => ({ domain: { count: async () => domainCount.n } }) }));
vi.mock('@/lib/runtime/admin-host', () => ({ hostMatchesAdminPattern: (h: string) => h === 'admin.example.com' }));
vi.mock('@/lib/db', () => ({ getBasePrisma: () => ({ domain: {} }) }));
vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 't1', tryGetTenantId: () => 't1' }));
vi.mock('@/lib/adapters/cache/page-host-keys', () => ({ invalidateTenantStorefrontCaches }));
vi.mock('@/lib/adapters/cache', () => ({ invalidateGlobalScriptsCache: vi.fn(async () => {}) }));
vi.mock('@/lib/storefront/domain-files-cache', () => ({ invalidateDomainFilesIndex: vi.fn(async () => {}) }));
vi.mock('@/composition/make-page-domain-backfill', () => ({
  makePageDomainBackfillDeps: () => ({}),
  makeScriptDomainBackfillDeps: () => ({}),
  makePageDefaultBackfillDeps: () => ({ repairDefaults }),
  migrateLegacyBrandLogo: async () => false,
}));
vi.mock('@/modules/authoring/application/backfill-page-domains', () => ({
  backfillPageDomains: vi.fn(async () => {
    calls.push('domain-backfill');
    return { inserted: 0, skipped: null };
  }),
  backfillPageDefaultDomains,
}));
vi.mock('@/modules/site-config/application/backfill-script-domains', () => ({
  backfillScriptDomains: vi.fn(async () => ({ copied: 0 })),
}));
vi.mock('@/modules/site-config/infra/prisma/domain.repository', () => ({
  PrismaDomainRepository: class {
    list = async () => [];
    findById = async () => ({ id: 'd2', host: 'b.com', isPrimary: false });
    findByHostAcrossTenants = async () => null;
    create = async () => ({ id: 'd3', host: 'c.com', isPrimary: false });
    setPrimary = async () => ({ id: 'd2', host: 'b.com', isPrimary: true });
    delete = async () => {};
  },
}));

import { makeSiteConfig } from './make-site-config';

describe('makeSiteConfig', () => {
  beforeEach(() => {
    calls.length = 0;
    domainCount.n = 1;
    vi.clearAllMocks();
  });

  it('drops the tenant storefront caches when the primary domain changes', async () => {
    await makeSiteConfig().domains.setPrimary('d2');
    expect(invalidateTenantStorefrontCaches).toHaveBeenCalledWith('t1');
  });

  it('repairs page defaults before dropping caches when a domain is removed', async () => {
    await makeSiteConfig().domains.remove('d2');
    expect(calls).toEqual(['repair', 'invalidate']);
  });

  it('drops the removed host from the domain files cache', async () => {
    const { invalidateDomainFilesIndex } = await import('@/lib/storefront/domain-files-cache');
    await makeSiteConfig().domains.remove('d2');
    expect(invalidateDomainFilesIndex).toHaveBeenCalledWith('t1', expect.any(String));
  });

  it('still drops caches when the default repair fails', async () => {
    repairDefaults.mockRejectedValueOnce(new Error('db down'));
    await makeSiteConfig().domains.remove('d2');
    expect(invalidateTenantStorefrontCaches).toHaveBeenCalledWith('t1');
  });

  it('runs the default backfill after the domain backfill when a domain is added', async () => {
    await makeSiteConfig().domains.add({ host: 'c.com' });
    expect(calls).toEqual(['domain-backfill', 'default-backfill', 'invalidate']);
  });

  it('copies pre-domain pages only onto the first domain, never onto a later brand', async () => {
    domainCount.n = 2;
    await makeSiteConfig().domains.add({ host: 'c.com' });
    expect(calls).toEqual(['default-backfill', 'invalidate']);
  });

  it('refuses the admin host as a storefront domain', async () => {
    await expect(makeSiteConfig().domains.add({ host: 'admin.example.com' })).rejects.toThrow(/admin/);
  });
});
