import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { invalidateFunnelScriptsCache } from '@/lib/adapters/cache';
import { PrismaFunnelDashboardRepository } from '@/modules/funnel-dashboard/infra/prisma/funnel.repository';
import { PrismaFunnelUrls } from '@/modules/funnel-dashboard/infra/prisma/funnel-url.repository';
import { invalidateFunnelUrls } from '@/lib/adapters/cache/page-host-keys';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { PrismaArmDomainCoverage } from '@/modules/funnel-dashboard/infra/prisma/arm-domain-coverage';
import { PrismaFunnelScriptRepository } from '@/modules/funnel-dashboard/infra/prisma/funnel-script.repository';
import { PrismaExperimentRepository } from '@/modules/funnel-dashboard/infra/prisma/experiment.repository';
import { PrismaExperimentResultsRepository } from '@/modules/funnel-dashboard/infra/prisma/experiment-results.repository';
import { PrismaAbTestAssignmentRepository } from '@/modules/funnel-dashboard/infra/prisma/ab-test-assignment.repository';
import { ManageFunnelsService } from '@/modules/funnel-dashboard/application/manage-funnels.service';
import { ManageFunnelScriptsService } from '@/modules/funnel-dashboard/application/manage-funnel-scripts.service';
import { ManageExperimentService } from '@/modules/funnel-dashboard/application/manage-experiment.service';
import type { FunnelTagsPort } from '@/modules/funnel-dashboard/application/ports';
import { makeTags } from './make-tags';
import { ExperimentResultsService } from '@/modules/funnel-dashboard/application/results.service';

function funnelTags(): FunnelTagsPort {
  const tags = makeTags();
  return {
    defaultKey: () => tags.defaultKey(),
    attributesOf: (ids) => tags.attributesOf('funnel', ids),
    check: (next) => tags.checkRequired('funnel', next),
    plan: (id, patch) => tags.plan('funnel', id, patch),
    set: (id, patch) => tags.set('funnel', id, patch),
    copy: (from, to) => tags.copy('funnel', from, to),
  };
}

export function makeFunnelDashboard() {
  const db = getTenantPrisma();
  const experimentRepo = new PrismaExperimentRepository(db);
  const armCoverage = new PrismaArmDomainCoverage(db);
  const urls = new PrismaFunnelUrls(db, armCoverage, () => invalidateFunnelUrls(getCurrentTenantId()));
  return {
    funnels: new ManageFunnelsService(new PrismaFunnelDashboardRepository(db), urls, funnelTags()),
    scripts: new ManageFunnelScriptsService(new PrismaFunnelScriptRepository(db), invalidateFunnelScriptsCache),
    experiments: new ManageExperimentService(experimentRepo, armCoverage),
    results: new ExperimentResultsService(new PrismaExperimentResultsRepository(db), experimentRepo),
    assignments: new PrismaAbTestAssignmentRepository(db),
  };
}
