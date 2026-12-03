import { beforeEach, describe, expect, it, vi } from 'vitest';

let pageType = 'CHECKOUT';
const db = vi.hoisted(() => ({
  funnel: { findMany: vi.fn() },
  page: { findFirst: vi.fn(), findMany: vi.fn() },
  pageDomain: { findMany: vi.fn(), findFirst: vi.fn() },
}));

vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({ getTenantPrisma: () => db }));
vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 't1' }));
vi.mock('@/composition/make-commerce-gateway', () => ({ makeStorefrontCatalogReadSide: vi.fn() }));
vi.mock('@/lib/branding/store-identity', () => ({ resolveBrand: vi.fn() }));

import { setCache } from '@/lib/adapters/cache';
import { MemoryCacheAdapter } from '@/lib/adapters/cache/memory';
import { getFunnelContext } from './storefront-data.loaders';

beforeEach(() => {
  vi.clearAllMocks();
  pageType = 'CHECKOUT';
  setCache(new MemoryCacheAdapter());
  db.funnel.findMany.mockResolvedValue([{ id: 'f1', steps: [{ pageId: 'other' }] }]);
  db.pageDomain.findMany.mockImplementation(async ({ where }: any) =>
    typeof where.pageId === 'string'
      ? [{ domainId: 'd1', domain: { host: 'viorabuy.store' }, page: { type: pageType } }]
      : [
          { pageId: 'ty', domain: { host: 'elsewhere.com', isPrimary: true } },
          { pageId: 'ty', domain: { host: 'viorabuy.store', isPrimary: false } },
        ],
  );
  db.pageDomain.findFirst.mockResolvedValue({ pageId: 'ty', slug: 'dziekujemy', page: { slug: 'thank-you' } });
});

describe('getFunnelContext for a checkout page outside every funnel', () => {
  it('continues to the first thank-you page on its own domains', async () => {
    const ctx = await getFunnelContext('co', null);
    expect(ctx).toEqual({ nextSlug: 'dziekujemy', nextHosts: ['viorabuy.store'], funnelId: null, funnelPageType: 'CHECKOUT', stepIndex: 0 });
    const lookup = db.pageDomain.findFirst.mock.calls[0][0];
    expect(lookup.where).toEqual({ domainId: { in: ['d1'] }, page: { status: 'PUBLISHED', type: { in: ['THANKYOU', 'thankyou'] } } });
    expect(lookup.orderBy[0]).toEqual({ page: { createdAt: 'asc' } });
    expect(db.page.findFirst).not.toHaveBeenCalled();
  });

  it('has no next step for other page types or without a thank-you page', async () => {
    pageType = 'CUSTOM';
    expect((await getFunnelContext('co', null)).nextSlug).toBeNull();
    pageType = 'CHECKOUT';
    db.pageDomain.findFirst.mockResolvedValue(null);
    expect((await getFunnelContext('co2', null)).nextSlug).toBeNull();
  });

  it('keeps an explicitly requested funnel strict', async () => {
    expect((await getFunnelContext('co', 'f-missing')).nextSlug).toBeNull();
    expect(db.pageDomain.findFirst).not.toHaveBeenCalled();
  });
});
