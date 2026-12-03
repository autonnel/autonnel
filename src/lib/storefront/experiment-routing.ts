import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { makeFunnelDashboard } from '@/composition/make-funnel-dashboard';
import { assignArm } from '@/modules/funnel-dashboard/application/assign-arm';
import { createLogger } from '@/lib/logger';

const logger = createLogger('ExperimentRouting');

interface FunnelStepJson {
  stepSlug?: string;
  pageId?: string;
}

// Returns null when no active split exists. Otherwise returns the assigned arm so the caller can
// stamp it for attribution. Variant arms whose target page is not attached to the request host
// are excluded before assignment, so a visitor there is assigned (and stamped) among the eligible
// arms only, normally control. `redirectSlug` is non-null only when the target differs from the
// current entry. Never throws into the render path.
export async function resolveEntryExperiment(input: {
  funnelId: string;
  host: string;
  currentPageId: string;
  currentPageSlug: string;
  trackingId: string;
}): Promise<{ experimentId: string; armId: string; redirectSlug: string | null } | null> {
  try {
    const dashboard = makeFunnelDashboard();
    const loaded = await dashboard.experiments.get(input.funnelId);
    if (!loaded) return null;

    const redirects = new Map<string, string | null>();
    for (const arm of loaded.arms) {
      const target = await armRedirect(arm, input);
      if (target !== undefined) redirects.set(arm.id, target);
    }
    const eligible = loaded.arms.filter((a) => redirects.has(a.id));

    const picked = await assignArm(dashboard.assignments, { ...loaded, arms: eligible }, input.trackingId);
    if (!picked) return null;
    return { experimentId: picked.experimentId, armId: picked.arm.id, redirectSlug: redirects.get(picked.arm.id) ?? null };
  } catch (error) {
    logger.error('resolveEntryExperiment failed; staying on entry', { error });
    return null;
  }
}

// undefined: the arm cannot be served on this host. null: serve the current entry page.
async function armRedirect(
  arm: { isControl: boolean; targetPageId: string | null; targetFunnelId: string | null },
  input: { funnelId: string; host: string; currentPageId: string; currentPageSlug: string },
): Promise<string | null | undefined> {
  if (arm.isControl || arm.targetFunnelId === input.funnelId) return null;
  const targetPageId = await resolveTargetPageId(arm.targetPageId, arm.targetFunnelId);
  if (!targetPageId) return undefined;
  if (targetPageId === input.currentPageId) return null;
  const slug = await slugOnHost(targetPageId, input.host);
  if (!slug) return undefined;
  return slug === input.currentPageSlug ? null : slug;
}

async function resolveTargetPageId(
  targetPageId: string | null,
  targetFunnelId: string | null,
): Promise<string | null> {
  if (targetPageId) return targetPageId;
  if (!targetFunnelId) return null;
  const funnel = (await getTenantPrisma().funnel.findFirst({
    where: { id: targetFunnelId },
    select: { steps: true },
  })) as { steps: unknown } | null;
  const steps = Array.isArray(funnel?.steps) ? (funnel!.steps as FunnelStepJson[]) : [];
  return steps[0]?.pageId ?? null;
}

async function slugOnHost(pageId: string, host: string): Promise<string | null> {
  const row = (await getTenantPrisma().pageDomain.findFirst({
    where: { pageId, domain: { host: host.toLowerCase() } },
    select: { slug: true },
  })) as { slug: string } | null;
  return row?.slug ?? null;
}
