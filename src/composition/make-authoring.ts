import type { PrismaClient } from '@prisma/client';
import { PrismaPageDashboardRepository } from '@/modules/authoring/infra/prisma/page-dashboard-repository';
import { PrismaPageDomainRepository } from '@/modules/authoring/infra/prisma/page-domain-repository';
import { PrismaAiChatSessionRepository } from '@/modules/authoring/infra/prisma/ai-chat-session-repository';
import { PageDashboardService } from '@/modules/authoring/application/page-dashboard-service';
import { PageTemplateService } from '@/modules/authoring/application/page-template-service';
import { PrismaPageTemplateRepository } from '@/modules/authoring/infra/prisma/page-template-repository';
import { AiChatSessionService } from '@/modules/authoring/application/ai-chat-session-service';
import { PrismaFunnelRepository } from '@/modules/authoring/infra/prisma/funnel-repository';
import { FunnelComposingService } from '@/modules/authoring/application/funnel-composing-service';
import { PrismaArmDomainCoverage } from '@/modules/funnel-dashboard/infra/prisma/arm-domain-coverage';
import { ArmDomainCoverageError } from '@/modules/funnel-dashboard/application/manage-experiment.service';
import { makeSafeFunnelPublisher } from './funnel-publishing';
import { assignDefaultFunnelUrl } from './default-funnel-url';

interface MakeAuthoringDeps {
  db: PrismaClient;
  events: { publish(events: unknown[]): Promise<void> };
  tenantId: string;
  invalidatePageCache: (tenantId: string, pageId: string, slug: string, hosts: string[]) => Promise<void>;
  invalidateTenantStorefrontCaches: (tenantId: string) => Promise<void>;
}

export function makeAuthoring(deps: MakeAuthoringDeps) {
  const funnels = new PrismaFunnelRepository(deps.db);
  const pageDashboardRepo = new PrismaPageDashboardRepository(
    deps.db,
    deps.tenantId,
    deps.invalidatePageCache,
    deps.invalidateTenantStorefrontCaches,
  );
  const pageDomainRepo = new PrismaPageDomainRepository(deps.db, deps.tenantId);
  const armDomains = new PrismaArmDomainCoverage(deps.db as never);
  const armCoverage = {
    async violationAfter(
      before: Map<string, Array<{ id: string; host: string }>>,
      after: Map<string, Array<{ id: string; host: string }>>,
    ): Promise<string | null> {
      const gap = await armDomains.gapAfterPageDomainChange(before, after);
      return gap ? new ArmDomainCoverageError(gap.pageName, gap.missing).message : null;
    },
  };
  const chatSessionRepo = new PrismaAiChatSessionRepository(deps.db);
  const events = deps.events as never;
  const pages = {
    async exists(pageId: string): Promise<boolean> {
      return (await deps.db.page.findUnique({ where: { id: pageId }, select: { id: true } })) !== null;
    },
  };

  return {
    funnelComposing: new FunnelComposingService({ funnels, pages, events, coverage: pageDomainRepo, publisher: makeSafeFunnelPublisher(deps.db), defaultUrl: { assign: assignDefaultFunnelUrl } }),
    pageDashboard: new PageDashboardService({ pages: pageDashboardRepo, pageDomains: pageDomainRepo, armCoverage }),
    aiChatSessions: new AiChatSessionService({ sessions: chatSessionRepo }),
    pageTemplates: new PageTemplateService({ templates: new PrismaPageTemplateRepository(deps.db), pages: pageDashboardRepo }),
  };
}
