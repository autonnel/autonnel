import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { CACHE_TTL, getCache, withJitter } from '@/lib/adapters/cache';
import { buildFunnelUrlCacheKey } from '@/lib/adapters/cache/page-host-keys';
import { loadPageEntryUrls } from './sibling-hosts';
import { entryPageIdOf, type OrderableStep } from '@/lib/funnel-step-order';
import { FunnelUrlError, normalizeFunnelUrlPath } from '@/lib/funnels/funnel-url-path';

const HIT_TTL = 10 * 60;

export interface FunnelEntry {
  funnelId: string;
  pageId: string;
  /** The page cannot be served on this host; visitors go to its own address instead. */
  redirectTo?: string;
}

// Only addresses a funnel could have been saved with, so bots never reach the database.
function canBeFunnelUrl(slug: string): boolean {
  try {
    return normalizeFunnelUrlPath(slug) === slug;
  } catch (error) {
    if (error instanceof FunnelUrlError) return false;
    throw error;
  }
}

interface FunnelRow {
  id: string;
  steps: unknown;
  urlDomainId: string | null;
}

async function queryFunnelEntry(host: string, path: string): Promise<FunnelEntry | null> {
  const db = getTenantPrisma();
  const funnels = (await db.funnel.findMany({
    where: { urlPath: path, OR: [{ urlDomain: { host } }, { urlDomainId: null }] },
    orderBy: { createdAt: 'asc' },
    select: { id: true, steps: true, urlDomainId: true },
  })) as FunnelRow[];
  const own = funnels.find((f) => f.urlDomainId);
  if (own) return entryOnHost(own, host);
  if (funnels.length === 0) return null;
  // Not a store domain: nothing to open or redirect from.
  if (!(await db.domain.findFirst({ where: { host }, select: { id: true } }))) return null;
  const entries = (await Promise.all(funnels.map((f) => entryOnHost(f, host)))).filter((e) => e !== null);
  return entries.find((e) => !e.redirectTo) ?? entries[0] ?? null;
}

async function entryOnHost(funnel: FunnelRow, host: string): Promise<FunnelEntry | null> {
  const db = getTenantPrisma();
  const steps = Array.isArray(funnel.steps) ? (funnel.steps as OrderableStep[]) : [];
  const pages = (await db.page.findMany({
    where: { id: { in: steps.map((s) => s?.pageId).filter((id): id is string => !!id) } },
    select: { id: true, type: true, status: true },
  })) as Array<{ id: string; type: string; status?: string }>;
  const typeById = new Map(pages.map((p) => [p.id, p.type]));
  const pageId = entryPageIdOf(steps, typeById);
  if (!pageId) return null;
  // Payment accounts and the thank-you page belong to the domain a checkout is attached to, and a URL
  // without a domain of its own only opens on the first page's domains.
  if (!funnel.urlDomainId || typeById.get(pageId)?.toUpperCase() === 'CHECKOUT') {
    const attached = await db.pageDomain.findFirst({ where: { pageId, domain: { host } }, select: { id: true } });
    if (!attached) {
      const redirectTo = pages.find((p) => p.id === pageId)?.status === 'PUBLISHED' ? (await loadPageEntryUrls([pageId])).get(pageId) : undefined;
      return redirectTo ? { funnelId: funnel.id, pageId, redirectTo } : null;
    }
  }
  return { funnelId: funnel.id, pageId };
}

// The page a funnel's own URL opens on this host, if the path is one.
export async function findFunnelEntryByUrl(rawHost: string, slug: string, opts: { fresh?: boolean } = {}): Promise<FunnelEntry | null> {
  if (!canBeFunnelUrl(slug)) return null;
  const host = rawHost.toLowerCase();
  const cache = getCache();
  const key = buildFunnelUrlCacheKey(getCurrentTenantId(), host, slug);
  const cached = opts.fresh ? null : await cache.get<{ entry: FunnelEntry | null }>(key);
  if (cached) return cached.entry;
  const entry = await queryFunnelEntry(host, slug);
  await cache.set(key, { entry }, withJitter(entry ? HIT_TTL : CACHE_TTL.NOT_FOUND));
  return entry;
}
