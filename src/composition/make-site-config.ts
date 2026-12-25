import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { getBasePrisma } from '@/lib/db';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { invalidateGlobalScriptsCache } from '@/lib/adapters/cache';
import { invalidateFunnelUrls, invalidateTenantStorefrontCaches } from '@/lib/adapters/cache/page-host-keys';
import { backfillPageDefaultDomains, backfillPageDomains } from '@/modules/authoring/application/backfill-page-domains';
import {
  makePageDefaultBackfillDeps,
  makePageDomainBackfillDeps,
  makeScriptDomainBackfillDeps,
  migrateLegacyBrandLogo,
} from '@/composition/make-page-domain-backfill';
import { repairPageDefaultDomains } from '@/composition/repair-page-default-domains';
import { whitelistDomainForMapsKey } from '@/lib/google-maps/referrer-whitelist';
import { hostMatchesAdminPattern } from '@/lib/runtime/admin-host';
import { backfillScriptDomains } from '@/modules/site-config/application/backfill-script-domains';
import { PrismaDomainRepository } from '@/modules/site-config/infra/prisma/domain.repository';
import { PrismaGlobalScriptRepository } from '@/modules/site-config/infra/prisma/global-script.repository';
import { ManageDomainsService } from '@/modules/site-config/application/manage-domains.service';
import { ManageScriptsService } from '@/modules/site-config/application/manage-scripts.service';
import { ManageDomainFilesService } from '@/modules/site-config/application/manage-domain-files.service';
import { PrismaDomainFileRepository } from '@/modules/site-config/infra/prisma/domain-file.repository';
import { getReservedFilePaths } from '@/lib/storefront/reserved-file-paths';
import { invalidateDomainFilesIndex } from '@/lib/storefront/domain-files-cache';

export function makeSiteConfig() {
  const db = getTenantPrisma();
  return {
    domains: new ManageDomainsService(
      new PrismaDomainRepository(db, getBasePrisma().domain as never),
      getCurrentTenantId,
      {
        onDomainAdded: async (host) => {
          const tenantId = getCurrentTenantId();
          await whitelistDomainForMapsKey(host);
          // Only the first domain inherits the pre-domain pages, scripts and logo. A later domain is a
          // new brand: copying everything onto it would serve one brand's pages and pixels on another.
          if ((await db.domain.count()) === 1) {
            await backfillPageDomains(makePageDomainBackfillDeps(tenantId));
            if ((await backfillScriptDomains(makeScriptDomainBackfillDeps(tenantId))).copied > 0) await invalidateGlobalScriptsCache(tenantId);
            await migrateLegacyBrandLogo(tenantId);
          }
          await backfillPageDefaultDomains(makePageDefaultBackfillDeps(tenantId));
          await invalidateTenantStorefrontCaches(tenantId);
        },
        onDomainRemoved: async (host) => {
          try {
            await repairPageDefaultDomains(getCurrentTenantId());
          } finally {
            await invalidateDomainFilesIndex(getCurrentTenantId(), host);
            await invalidateFunnelUrls(getCurrentTenantId());
          }
        },
        onPrimaryChanged: () => invalidateTenantStorefrontCaches(getCurrentTenantId()),
      },
      hostMatchesAdminPattern,
    ),
    scripts: new ManageScriptsService(new PrismaGlobalScriptRepository(db), getCurrentTenantId, invalidateGlobalScriptsCache),
    files: new ManageDomainFilesService(new PrismaDomainFileRepository(db), getReservedFilePaths, async (domainId) => {
      const domain = await db.domain.findFirst({ where: { id: domainId }, select: { host: true } });
      if (domain) await invalidateDomainFilesIndex(getCurrentTenantId(), domain.host);
    }),
  };
}
