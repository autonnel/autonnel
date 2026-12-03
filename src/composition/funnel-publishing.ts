import type { PrismaClient } from '@prisma/client';
import { FunnelPublishingService } from '@/modules/authoring/application/funnel-publishing-service';
import { PrismaFunnelPublicationStore } from '@/modules/authoring/infra/prisma/funnel-publication-store';
import { createLogger } from '@/lib/logger';

const logger = createLogger('FunnelPublishing');

type Steps = { stepSlug: string; pageId: string }[];

function makeService(db: PrismaClient): FunnelPublishingService {
  const store = new PrismaFunnelPublicationStore(db);
  return new FunnelPublishingService({ publications: store, pages: store });
}

// A failed snapshot must not fail the step edit that triggered it; checkout republishes on demand.
export function makeSafeFunnelPublisher(db: PrismaClient) {
  const service = makeService(db);
  return {
    async publish(funnel: { id: string; steps: readonly { stepSlug: string; pageId: string }[] }) {
      try {
        return await service.publish(funnel);
      } catch (error) {
        logger.warn('Failed to publish funnel snapshot', { error, funnelId: funnel.id });
        return null;
      }
    },
  };
}

// Funnels saved before snapshots existed (or edited outside the composing service) have no
// publication; checkout publishes the live funnel that owns the step the first time it is hit.
// Only steps whose page is attached to the request host's domain count, since slugs are per domain.
export async function publishFunnelForStep(db: PrismaClient, slug: string, domainId: string): Promise<boolean> {
  const page = await db.pageDomain.findFirst({ where: { domainId, slug }, select: { pageId: true } });
  const funnels = await db.funnel.findMany({ select: { id: true, steps: true }, orderBy: { updatedAt: 'desc' } });
  const candidates = funnels.flatMap((f) => {
    const steps = Array.isArray(f.steps) ? (f.steps as Steps) : [];
    return steps
      .filter((s) => s?.pageId && (s.stepSlug === slug || s.pageId === page?.pageId))
      .map((s) => ({ funnel: f, pageId: s.pageId }));
  });
  if (candidates.length === 0) return false;
  const attached = await db.pageDomain.findMany({
    where: { domainId, pageId: { in: [...new Set(candidates.map((c) => c.pageId))] } },
    select: { pageId: true },
  });
  const onDomain = new Set(attached.map((a) => a.pageId));
  const owner = candidates.find((c) => onDomain.has(c.pageId))?.funnel;
  if (!owner) return false;
  return (await makeService(db).publish({ id: owner.id, steps: owner.steps as Steps })) !== null;
}
