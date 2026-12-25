import { getCache, invalidatePageCache, PFX_PAGE, PFX_FUNNEL_CTX, PFX_REDIRECT } from './index';

const PFX_FUNNEL_URL = 'funnelurl1:';

// Host keys live under the tenant page namespace so a tenant-wide page drop clears them too.
export function buildPageCacheKeyByHostSlug(tenantId: string, host: string, slug: string): string {
  return `${PFX_PAGE}${tenantId}:host:${host.toLowerCase()}:slug:${slug}`;
}

export function buildPageMissCacheKeyByHost(tenantId: string, host: string, slug: string): string {
  return `${PFX_PAGE}${tenantId}:host:${host.toLowerCase()}:miss:${slug}`;
}

// Which funnel and page a funnel URL opens.
export function buildFunnelUrlCacheKey(tenantId: string, host: string, path: string): string {
  return `${PFX_FUNNEL_URL}${tenantId}:${host.toLowerCase()}:${path}`;
}

export async function invalidateFunnelUrls(tenantId: string): Promise<void> {
  await getCache().deletePattern(`${PFX_FUNNEL_URL}${tenantId}:*`);
}

// /n redirect targets, tenant-scoped so domain and funnel changes can drop them.
export function buildFunnelRedirectCacheKey(tenantId: string, funnelId: string, stepSlug: string): string {
  return `${PFX_REDIRECT}${tenantId}:${funnelId}:${stepSlug}`;
}

export async function invalidateFunnelRedirects(tenantId: string, funnelId: string): Promise<void> {
  await getCache().deletePattern(buildFunnelRedirectCacheKey(tenantId, funnelId, '*'));
}

export async function invalidatePageHosts(
  tenantId: string,
  pageId: string,
  slug: string,
  hosts: string[],
): Promise<void> {
  const cache = getCache();
  const unique = [...new Set(hosts.map((h) => h.toLowerCase()))];
  await Promise.all([
    invalidatePageCache(tenantId, pageId),
    ...unique.flatMap((host) => [
      cache.delete(buildPageCacheKeyByHostSlug(tenantId, host, slug)),
      cache.delete(buildPageMissCacheKeyByHost(tenantId, host, slug)),
    ]),
  ]);
}

// Domain membership changes can move any page or funnel target, so drop the tenant's
// storefront page, funnel-context and /n redirect entries in one go.
export async function invalidateTenantStorefrontCaches(tenantId: string): Promise<void> {
  const cache = getCache();
  await Promise.all([
    cache.deletePattern(`${PFX_PAGE}${tenantId}:*`),
    cache.deletePattern(`${PFX_FUNNEL_CTX}${tenantId}:*`),
    cache.deletePattern(`${PFX_REDIRECT}${tenantId}:*`),
    invalidateFunnelUrls(tenantId),
  ]);
}
