import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { getCurrentTenantId } from '@/lib/tenant/context';
import {
  getCache,
  getPageFromCacheById,
  buildPageCacheKeyById,
  CACHE_TTL,
  withJitter,
  type PageCacheData,
} from '@/lib/adapters/cache';
import { buildPageCacheKeyByHostSlug, buildPageMissCacheKeyByHost } from '@/lib/adapters/cache/page-host-keys';

const ROOT_SLUGS = ['/', '/index', 'index', ''];

function isRootSlug(pageSlug: string): boolean {
  return !pageSlug || pageSlug === '/';
}

// A concrete (non-root) slug resolves to exactly one page per host, so a miss is safely
// negative-cacheable. The root path falls through fallback queries a new page can change.
function isNegativeCacheable(pageSlug: string): boolean {
  return !isRootSlug(pageSlug) && pageSlug !== '/index' && pageSlug !== 'index';
}

function cacheDataToPage(data: PageCacheData): any {
  return {
    id: data.id,
    tenantId: data.tenantId,
    name: data.name,
    slug: data.slug,
    type: data.type,
    publishedData: data.publishedData,
    draftData: null,
    htmlContent: data.htmlContent,
    editorType: data.editorType,
    settings: data.settings,
    meta: data.meta,
    status: 'PUBLISHED',
  };
}

function toCacheData(page: any): PageCacheData {
  return {
    id: page.id,
    tenantId: page.tenantId,
    name: page.name,
    slug: page.slug,
    type: page.type,
    publishedData: page.publishedData,
    htmlContent: page.htmlContent,
    editorType: page.editorType,
    settings: page.settings,
    meta: page.meta,
  };
}

const FUNNEL_ONLY_TYPES = ['CHECKOUT', 'UPSELL', 'THANKYOU', 'ERROR', 'checkout', 'upsell', 'thankyou', 'error'];

function isServable(page: any): boolean {
  return !!page && page.status === 'PUBLISHED' && !!(page.publishedData || page.htmlContent);
}

type PageScope = Record<string, unknown>;

// Root fallbacks in order: slug `/`, index slugs, first CUSTOM page, first page that can stand alone.
// Every query stays inside `scope`, so a host never falls back to a page attached to another host.
// Funnel-only steps are never a homepage: they need a checkout session, and a domain holding only a
// checkout would otherwise greet visitors with it.
async function findWithRootFallbacks(
  pageSlug: string,
  scope: PageScope,
  slugWhere: (slug: unknown) => PageScope,
): Promise<any | null> {
  const prisma = getTenantPrisma();
  const page = await prisma.page.findFirst({ where: { ...scope, ...slugWhere(pageSlug || '/') } });
  if (page || !isRootSlug(pageSlug)) return page;

  const oldestFirst = { createdAt: 'asc' as const };
  return (
    (await prisma.page.findFirst({ where: { ...scope, ...slugWhere({ in: ROOT_SLUGS }) }, orderBy: oldestFirst })) ??
    (await prisma.page.findFirst({ where: { ...scope, ...slugWhere(undefined), type: 'CUSTOM' }, orderBy: oldestFirst })) ??
    (await prisma.page.findFirst({ where: { ...scope, ...slugWhere(undefined), type: { notIn: FUNNEL_ONLY_TYPES } }, orderBy: oldestFirst }))
  );
}

async function findDomainId(host: string): Promise<string | null> {
  const domain = await getTenantPrisma().domain.findFirst({ where: { host }, select: { id: true } });
  return domain?.id ?? null;
}

async function queryPublishedPageOnHost(host: string, pageSlug: string): Promise<any | null> {
  const domainId = await findDomainId(host);
  if (!domainId) return null;
  return findWithRootFallbacks(pageSlug, { status: 'PUBLISHED' }, (slug) => ({
    domains: { some: slug === undefined ? { domainId } : { domainId, slug } },
  }));
}

const _pageInFlight = new Map<string, Promise<any | null>>();

export async function findPublishedPageByHost(rawHost: string, pageSlug: string): Promise<any | null> {
  const host = rawHost.toLowerCase();
  const slug = pageSlug || '/';
  const tenantId = getCurrentTenantId();
  const cache = getCache();

  const hit = await cache.get<PageCacheData>(buildPageCacheKeyByHostSlug(tenantId, host, slug));
  if (hit) return cacheDataToPage(hit);

  const negativeCacheable = isNegativeCacheable(pageSlug);
  const missKey = buildPageMissCacheKeyByHost(tenantId, host, slug);
  if (negativeCacheable && (await cache.get<true>(missKey)) === true) return null;

  const flightKey = `${tenantId}:${host}:${slug}`;
  const inFlight = _pageInFlight.get(flightKey);
  if (inFlight) return inFlight;

  const work = (async () => {
    const page = await queryPublishedPageOnHost(host, pageSlug);
    if (isServable(page)) {
      const data = toCacheData(page);
      // Keyed by the page's own slug so slug and domain invalidation clear it.
      await Promise.all([
        cache.set(buildPageCacheKeyByHostSlug(tenantId, host, page.slug), data, withJitter(CACHE_TTL.PAGE)),
        cache.set(buildPageCacheKeyById(tenantId, page.id), data, withJitter(CACHE_TTL.PAGE)),
      ]);
    } else if (!page && negativeCacheable) {
      await cache.set(missKey, true, withJitter(CACHE_TTL.NOT_FOUND));
    }
    return page;
  })();

  _pageInFlight.set(flightKey, work);
  try {
    return await work;
  } finally {
    _pageInFlight.delete(flightKey);
  }
}

// Not domain-gated: used for admin-configured targets such as storefront guard swaps.
export async function findPublishedPageById(pageId: string): Promise<any | null> {
  const tenantId = getCurrentTenantId();
  const hit = await getPageFromCacheById(tenantId, pageId);
  if (hit) return cacheDataToPage(hit);

  const page = await getTenantPrisma().page.findFirst({ where: { id: pageId, status: 'PUBLISHED' } });
  if (page && isServable(page)) {
    await getCache().set(buildPageCacheKeyById(tenantId, page.id), toCacheData(page), withJitter(CACHE_TTL.PAGE));
  }
  return page;
}

export async function findPageByIdIncludingDrafts(pageId: string): Promise<any | null> {
  return getTenantPrisma().page.findFirst({ where: { id: pageId } });
}

// Legacy preview links without a page id: tenant-wide slug lookup, drafts allowed.
export async function findPageIncludingDrafts(pageSlug: string): Promise<any | null> {
  return findWithRootFallbacks(pageSlug, {}, (slug) => (slug === undefined ? {} : { slug }));
}

export async function countPublishedPagesOnHost(rawHost: string): Promise<number> {
  const domainId = await findDomainId(rawHost.toLowerCase());
  if (!domainId) return 0;
  return getTenantPrisma().page.count({ where: { status: 'PUBLISHED', domains: { some: { domainId } } } });
}
