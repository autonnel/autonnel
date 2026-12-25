import { entryPageIdOf, type OrderableStep } from '@/lib/funnel-step-order';
import { funnelUrlHref, funnelUrlOf, type FunnelUrlRow } from './funnel-url';

export interface FunnelPageUrl {
  funnelId: string;
  host: string;
  href: string;
}

// Funnel URLs by the page each one opens.
export async function funnelUrlsByPage(
  funnels: Array<{ id: string; steps: unknown } & FunnelUrlRow>,
  loadTypes: (pageIds: string[]) => Promise<Array<{ id: string; type: string | null }>>,
): Promise<Map<string, FunnelPageUrl[]>> {
  const out = new Map<string, FunnelPageUrl[]>();
  const withUrl = funnels.flatMap((f) => {
    const url = funnelUrlOf(f);
    return url && Array.isArray(f.steps) ? [{ id: f.id, url, steps: (f.steps as OrderableStep[]).filter(Boolean) }] : [];
  });
  if (withUrl.length === 0) return out;
  const pageIds = [...new Set(withUrl.flatMap((f) => f.steps.map((s) => s.pageId)))].filter((id): id is string => !!id);
  const typeById = new Map((await loadTypes(pageIds)).map((p) => [p.id, p.type]));
  for (const { id, url, steps } of withUrl) {
    const pageId = entryPageIdOf(steps, typeById);
    if (!pageId) continue;
    out.set(pageId, [...(out.get(pageId) ?? []), { funnelId: id, host: url.domain.toLowerCase(), href: funnelUrlHref(url) }]);
  }
  return out;
}
