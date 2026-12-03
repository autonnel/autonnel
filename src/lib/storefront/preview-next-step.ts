import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { nextStepInWorkflow } from '@/lib/funnel-step-order';
import { buildPreviewUrl } from '@/components/page-editor/preview-url';

// Preview CTAs point at the next step's preview by page id, since slugs are only unique per domain.
export async function previewNextStepUrl(pageId: string, funnelId: string | null): Promise<string | null> {
  const db = getTenantPrisma();
  const funnels = await db.funnel.findMany({ where: funnelId ? { id: funnelId } : {}, select: { id: true, steps: true } });
  for (const f of funnels) {
    const steps = Array.isArray(f.steps) ? (f.steps as Array<{ stepSlug?: string; pageId?: string }>) : [];
    if (!steps.some((s) => s?.pageId === pageId)) continue;
    const ids = steps.map((s) => s?.pageId).filter((id): id is string => !!id);
    const pages = await db.page.findMany({ where: { id: { in: ids } }, select: { id: true, type: true, slug: true } });
    const { next } = nextStepInWorkflow(steps, new Map(pages.map((p) => [p.id, p.type as string | null])), pageId);
    const nextPage = next?.pageId ? pages.find((p) => p.id === next.pageId) : undefined;
    if (!nextPage) return null;
    return `${buildPreviewUrl(nextPage.slug, nextPage.id)}&funnelId=${encodeURIComponent(f.id)}`;
  }
  return null;
}
