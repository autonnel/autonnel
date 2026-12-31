import { describe, it, expect, vi, beforeEach } from 'vitest';

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    page: { findFirst: vi.fn(), findMany: vi.fn() },
    funnel: { findMany: vi.fn(), findFirst: vi.fn().mockResolvedValue(null) },
    domain: { findFirst: vi.fn() },
    pageDomain: { findMany: vi.fn() },
    domainPaymentAccount: { findMany: vi.fn() },
    globalScript: { findMany: vi.fn() },
    funnelScript: { findMany: vi.fn() },
    appConfig: { findUnique: vi.fn() },
  },
}));

vi.mock('@/lib/db', () => ({
  prisma: prismaMock,
  default: prismaMock,
  getBasePrisma: () => prismaMock,
  getRequestDb: () => ({ tenant: prismaMock }),
  requestMemo: (_key: string, load: () => Promise<unknown>) => load(),
  sharedFlight: (_key: string, load: () => Promise<unknown>) => load(),
}));
vi.mock('@/lib/runtime/env', () => ({
  getEnv: () => undefined,
  isCloudflareRuntime: () => false,
  getBinding: () => undefined,
}));
vi.mock('@/lib/config/keys', () => ({
  getDefaultCdnUrl: () => Promise.resolve(undefined),
  getGoogleMapsApiKey: () => Promise.resolve(undefined),
}));
vi.mock('@/lib/branding/store-identity', () => ({
  resolveBrand: () => Promise.resolve({ host: null, storeName: '', logoUrl: null, faviconUrl: null }),
}));

import { setCache, type PageCacheData } from '@/lib/adapters/cache';
import { MemoryCacheAdapter } from '@/lib/adapters/cache/memory';
import { buildPageCacheKeyByHostSlug } from '@/lib/adapters/cache/page-host-keys';
import { findPublishedPageByHost } from '@/lib/storefront/find-page-by-host';
import { findPageIncludingDrafts, getStorefrontPageData } from '@/lib/storefront/storefront-data.service';

const HOST = 'shop.test';
let cache: MemoryCacheAdapter;

beforeEach(() => {
  vi.clearAllMocks();
  cache = new MemoryCacheAdapter();
  setCache(cache);
  prismaMock.domain.findFirst.mockResolvedValue({ id: 'd1' });
});

const cached: PageCacheData = {
  id: 'p1',
  tenantId: 'default',
  name: 'Checkout',
  slug: 'checkout-wellness',
  type: 'CHECKOUT',
  publishedData: { content: [] },
  htmlContent: null,
  editorType: 'PUCK',
  settings: { headContent: '' },
  meta: { title: 'Checkout' },
};

const hostKey = buildPageCacheKeyByHostSlug('default', HOST, 'checkout-wellness');

describe('findPublishedPageByHost read-through cache', () => {
  it('returns the cached page without querying the DB on a cache hit', async () => {
    await cache.set(hostKey, cached);
    const page = await findPublishedPageByHost(HOST, 'checkout-wellness');
    expect(page.id).toBe('p1');
    expect(page.type).toBe('CHECKOUT');
    expect(page.publishedData).toEqual({ content: [] });
    expect(prismaMock.page.findFirst).not.toHaveBeenCalled();
  });

  it('falls back to the DB on a miss and populates the host cache', async () => {
    prismaMock.page.findFirst.mockResolvedValue({
      id: 'p1', tenantId: 'default', name: 'Checkout', slug: 'checkout-wellness',
      type: 'CHECKOUT', status: 'PUBLISHED', publishedData: { content: [] },
      htmlContent: null, editorType: 'PUCK', settings: {}, meta: {},
    });
    const page = await findPublishedPageByHost(HOST, 'checkout-wellness');
    expect(page.id).toBe('p1');
    expect(prismaMock.page.findFirst).toHaveBeenCalledTimes(1);
    const stored = await cache.get<PageCacheData>(hostKey);
    expect(stored?.id).toBe('p1');
  });

  it('findPageIncludingDrafts never reads or writes the published cache', async () => {
    await cache.set(hostKey, cached);
    prismaMock.page.findFirst.mockResolvedValue({
      id: 'draft', tenantId: 'default', slug: 'checkout-wellness', type: 'CHECKOUT',
      status: 'DRAFT', draftData: { content: ['draft'] }, publishedData: null,
    });
    const page = await findPageIncludingDrafts('checkout-wellness');
    expect(page.id).toBe('draft');
    expect(prismaMock.page.findFirst).toHaveBeenCalledTimes(1);
    expect((await cache.get<PageCacheData>(hostKey))?.id).toBe('p1');
  });
});

describe('getStorefrontPageData parallelization', () => {
  beforeEach(() => {
    prismaMock.globalScript.findMany.mockResolvedValue([]);
    prismaMock.funnelScript.findMany.mockResolvedValue([]);
    prismaMock.funnel.findMany.mockResolvedValue([]);
    prismaMock.page.findMany.mockResolvedValue([]);
    prismaMock.pageDomain.findMany.mockResolvedValue([]);
    prismaMock.domainPaymentAccount.findMany.mockResolvedValue([]);
  });

  it('returns a full StorefrontPageData with the page resolved from cache', async () => {
    await cache.set(hostKey, cached);
    const data = await getStorefrontPageData(HOST, 'checkout-wellness', null);
    expect(data).not.toBeNull();
    expect(data!.page.id).toBe('p1');
    expect(data!.paymentConfig).toEqual({ paypal: null, providers: {} });
    expect(prismaMock.domainPaymentAccount.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { domainId: 'd1' } }));
    expect(Array.isArray(data!.headScripts)).toBe(true);
    expect(prismaMock.page.findFirst).not.toHaveBeenCalled();
  });

  it('returns null and does not load funnel/payment when the page is missing', async () => {
    prismaMock.page.findFirst.mockResolvedValue(null);
    const data = await getStorefrontPageData(HOST, 'does-not-exist', null);
    expect(data).toBeNull();
    // Only the funnel URL lookup.
    expect(prismaMock.funnel.findMany.mock.calls.map(([args]) => args.where.urlPath)).toEqual(['does-not-exist']);
    expect(prismaMock.funnelScript.findMany).not.toHaveBeenCalled();
  });
});
