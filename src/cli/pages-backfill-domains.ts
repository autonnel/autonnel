import { getBasePrisma } from '@/lib/db';
import { runWithTenant } from '@/lib/tenant/context';
import { backfillPageDefaultDomains, backfillPageDomains } from '@/modules/authoring/application/backfill-page-domains';
import {
  makePageDefaultBackfillDeps,
  makePageDomainBackfillDeps,
  makeScriptDomainBackfillDeps,
  migrateLegacyBrandLogo,
  migrateMergedDomainGrants,
  backfillOrderStorefrontHosts,
  migrateDomainNoindexToInherit,
} from '@/composition/make-page-domain-backfill';
import { backfillScriptDomains } from '@/modules/site-config/application/backfill-script-domains';

export async function runPagesBackfillDomains(_args: string[]): Promise<void> {
  try {
    const db = getBasePrisma();
    const [pageTenants, domainTenants] = await Promise.all([
      db.page.findMany({ distinct: ['tenantId'], select: { tenantId: true } }),
      db.domain.findMany({ distinct: ['tenantId'], select: { tenantId: true } }),
    ]);
    const tenantIds = [...new Set([...pageTenants, ...domainTenants].map((r) => r.tenantId))];
    for (const tenantId of tenantIds) {
      const result = await runWithTenant(tenantId, () => backfillPageDomains(makePageDomainBackfillDeps(tenantId)));
      const detail = result.skipped ? `skipped (${result.skipped})` : `inserted ${result.inserted}`;
      // Runs even when either marker is set: covers tenants backfilled before defaults existed and
      // recovers a delete-time repair that failed (repair is idempotent).
      const defaults = await runWithTenant(tenantId, async () => {
        const deps = makePageDefaultBackfillDeps(tenantId);
        const result = await backfillPageDefaultDomains(deps);
        return result.skipped === 'marker' ? { updated: await deps.repairDefaults(), skipped: null } : result;
      });
      const defaultDetail = defaults.skipped ? `skipped (${defaults.skipped})` : `set ${defaults.updated}`;
      const scripts = await runWithTenant(tenantId, () => backfillScriptDomains(makeScriptDomainBackfillDeps(tenantId)));
      const logo = await runWithTenant(tenantId, () => migrateLegacyBrandLogo(tenantId));
      const roles = await runWithTenant(tenantId, () => migrateMergedDomainGrants(tenantId));
      const orders = await runWithTenant(tenantId, () => backfillOrderStorefrontHosts(tenantId));
      const noindex = await runWithTenant(tenantId, () => migrateDomainNoindexToInherit(tenantId));
      process.stdout.write(
        `tenant ${tenantId}: pages ${detail}, defaults ${defaultDetail}, custom code copies ${scripts.copied}, roles moved to the Domains permission ${roles}, orders given their checkout domain ${orders}, domains set to follow the site-wide noindex ${noindex ?? 'skipped (marker)'}${logo ? ', legacy logo moved to the primary domain' : ''}\n`,
      );
    }
    if (tenantIds.length === 0) process.stdout.write('No tenants found.\n');
  } catch (err) {
    process.stderr.write(`Error: ${(err as Error).message}\n`);
    process.exit(1);
  }
}
