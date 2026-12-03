import { getBasePrisma } from './db';
import { withTenantWhere } from './repositories/tenant-helpers';
import { nextStepInWorkflow, orderStepsByWorkflow } from './funnel-step-order';

interface FunnelStep {
  stepSlug?: string;
  pageId?: string;
}

function readSteps(steps: unknown): FunnelStep[] {
  return Array.isArray(steps) ? (steps as FunnelStep[]) : [];
}

// "Next step" must follow the funnel workflow (landing→checkout→upsell→thankyou), not the raw
// stored array order, so an upsell appended after checkout is still reached. Needs page types.
async function stepTypesByPageId(steps: FunnelStep[]): Promise<Map<string, string | null>> {
  const ids = steps.map((s) => s.pageId).filter((id): id is string => !!id);
  if (ids.length === 0) return new Map();
  const prisma = getBasePrisma();
  const pages = await prisma.page.findMany({
    where: withTenantWhere({ id: { in: ids } }),
    select: { id: true, type: true },
  });
  return new Map(pages.map((p) => [p.id, p.type as string | null]));
}

// True when the workflow step immediately after this page is an UPSELL, used to decide whether to
// defer PayPal capture at checkout so the upsell can be merged into the same order.
export async function funnelNextStepIsUpsell(pageId: string, funnelId: string | null | undefined): Promise<boolean> {
  const prisma = getBasePrisma();
  const where = funnelId ? withTenantWhere({ id: funnelId }) : withTenantWhere({});
  const funnels = await prisma.funnel.findMany({ where, select: { steps: true } });
  for (const f of funnels) {
    const steps = readSteps(f.steps);
    if (!steps.some((s) => s?.pageId === pageId)) continue;
    const types = await stepTypesByPageId(steps);
    const { next } = nextStepInWorkflow(steps, types, pageId);
    if (!next?.pageId) return false;
    return (types.get(next.pageId) ?? '').toUpperCase() === 'UPSELL';
  }
  return false;
}

// The last UPSELL step of the run that starts at this page, so a skipped chain can jump to the step
// after it (the thank-you page). Returns the page itself when it is not in a funnel.
export async function lastUpsellInChain(pageId: string, funnelId: string | null | undefined): Promise<string> {
  const prisma = getBasePrisma();
  const where = funnelId ? withTenantWhere({ id: funnelId }) : withTenantWhere({});
  const funnels = await prisma.funnel.findMany({ where, select: { steps: true } });
  for (const f of funnels) {
    const steps = readSteps(f.steps);
    if (!steps.some((s) => s?.pageId === pageId)) continue;
    const types = await stepTypesByPageId(steps);
    const ordered = orderStepsByWorkflow(steps, types);
    const isUpsell = (step: FunnelStep | undefined) => (types.get(step?.pageId ?? '') ?? '').toUpperCase() === 'UPSELL';
    let i = ordered.findIndex((s) => s.pageId === pageId);
    while (i >= 0 && isUpsell(ordered[i + 1])) i++;
    return ordered[i]?.pageId ?? pageId;
  }
  return pageId;
}
