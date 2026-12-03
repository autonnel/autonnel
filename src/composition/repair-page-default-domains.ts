import { runWithTenant, tryGetTenantId } from '@/lib/tenant/context';
import { invalidateTenantStorefrontCaches } from '@/lib/adapters/cache/page-host-keys';
import { makePageDefaultBackfillDeps } from '@/composition/make-page-domain-backfill';

// Call after deleting a Domain row outside ManageDomainsService: the cascade may have
// removed a page's default PageDomain. Returns the number of pages repaired.
export async function repairPageDefaultDomains(tenantId: string): Promise<number> {
  const run = async () => {
    try {
      return await makePageDefaultBackfillDeps(tenantId).repairDefaults();
    } finally {
      await invalidateTenantStorefrontCaches(tenantId);
    }
  };
  return tryGetTenantId() === tenantId ? run() : runWithTenant(tenantId, run);
}
