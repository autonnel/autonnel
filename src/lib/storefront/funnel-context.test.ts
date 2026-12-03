import { beforeEach, describe, expect, it, vi } from 'vitest';

const { funnelFindMany, pageFindMany, pageDomainFindMany } = vi.hoisted(() => ({
  funnelFindMany: vi.fn(),
  pageFindMany: vi.fn(),
  pageDomainFindMany: vi.fn(),
}));

vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({
    funnel: { findMany: funnelFindMany },
    page: { findMany: pageFindMany },
    pageDomain: { findMany: pageDomainFindMany },
  }),
}));
vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 't1' }));
vi.mock('@/composition/make-commerce-gateway', () => ({ makeStorefrontCatalogReadSide: vi.fn() }));
vi.mock('@/lib/branding/store-identity', () => ({ resolveBrand: vi.fn() }));

import { getCache, setCache, buildFunnelContextCacheKey } from '@/lib/adapters/cache';
import { MemoryCacheAdapter } from '@/lib/adapters/cache/memory';
import { getFunnelContext } from './storefront-data.loaders';

beforeEach(() => {
  vi.clearAllMocks();
  setCache(new MemoryCacheAdapter());
  // Stored order puts thankyou before checkout; workflow order must still pick checkout.
  funnelFindMany.mockResolvedValue([
    { id: 'f1', steps: [{ pageId: 'lp' }, { pageId: 'ty' }, { pageId: 'co' }] },
  ]);
  pageFindMany.mockResolvedValue([
    { id: 'lp', type: 'LANDING', slug: 'lp' },
    { id: 'co', type: 'CHECKOUT', slug: 'checkout' },
    { id: 'ty', type: 'THANKYOU', slug: 'thanks' },
  ]);
  pageDomainFindMany.mockResolvedValue([
    { pageId: 'co', domain: { host: 'pay.com', isPrimary: false } },
    { pageId: 'co', domain: { host: 'main.com', isPrimary: true } },
  ]);
});

describe('getFunnelContext', () => {
  it('resolves the next page slug and hosts, not a URL', async () => {
    const ctx = await getFunnelContext('lp', null);
    expect(ctx).toEqual({
      nextSlug: 'checkout',
      nextHosts: ['main.com', 'pay.com'],
      funnelId: 'f1',
      funnelPageType: 'LANDING',
      stepIndex: 0,
    });
    expect(pageDomainFindMany.mock.calls[0][0].where).toEqual({ pageId: { in: ['co'] } });
  });

  it('caches the host-independent context under the funnelctx3 prefix', async () => {
    await getFunnelContext('lp', null);
    const key = buildFunnelContextCacheKey('t1', 'lp', null);
    expect(key.startsWith('funnelctx3:')).toBe(true);
    expect(await getCache().get(key)).toMatchObject({ nextSlug: 'checkout', nextHosts: ['main.com', 'pay.com'] });
    await getFunnelContext('lp', null);
    expect(funnelFindMany).toHaveBeenCalledTimes(1);
  });

  it('has no next step on the last page', async () => {
    const ctx = await getFunnelContext('ty', null);
    expect(ctx.nextSlug).toBeNull();
    expect(ctx.nextHosts).toEqual([]);
  });
});
