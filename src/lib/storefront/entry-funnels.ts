import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { CACHE_TTL, getCache } from '@/lib/adapters/cache';
import { firstPageIdOf, type OrderableStep } from '@/lib/funnel-step-order';

const PFX_ENTRY_FUNNELS = 'funnelentry1:';

function stepsOf(value: unknown): OrderableStep[] {
  return Array.isArray(value) ? (value as OrderableStep[]) : [];
}

async function queryEntryFunnelIds(pageId: string): Promise<string[]> {
  const db = getTenantPrisma();
  const funnels = await db.funnel.findMany({
    where: { steps: { array_contains: [{ pageId }] } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, steps: true },
  });
  if (funnels.length === 0) return [];
  const stepPageIds = new Set(funnels.flatMap((f) => stepsOf(f.steps).map((s) => s?.pageId)).filter((id): id is string => !!id));
  const pages = await db.page.findMany({ where: { id: { in: [...stepPageIds] } }, select: { id: true, type: true } });
  const typeById = new Map(pages.map((p) => [p.id, p.type as string | null]));
  return funnels.filter((f) => firstPageIdOf(stepsOf(f.steps), typeById) === pageId).map((f) => f.id);
}

// Funnels whose first page is this one, oldest first. Never invalidated: the TTL is about the KV
// edge delay, so an explicit delete would not make a change visible any sooner.
export async function loadEntryFunnelIds(pageId: string): Promise<string[]> {
  const cache = getCache();
  const key = `${PFX_ENTRY_FUNNELS}${getCurrentTenantId()}:${pageId}`;
  const hit = await cache.get<string[]>(key);
  if (hit) return hit;
  const ids = await queryEntryFunnelIds(pageId);
  await cache.set(key, ids, CACHE_TTL.TEMPORARY);
  return ids;
}

// The funnel a page request certainly belongs to. A funnelId query is only believed when it names
// a funnel this page starts, so a visitor cannot detach a request from its funnel.
export function resolveRequestFunnel(entryOf: string[], funnelIdFromQuery: string | null): string | null {
  if (funnelIdFromQuery && entryOf.includes(funnelIdFromQuery)) return funnelIdFromQuery;
  return entryOf.length === 1 ? entryOf[0] : null;
}
