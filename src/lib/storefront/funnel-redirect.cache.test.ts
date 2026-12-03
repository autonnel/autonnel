import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

const { pageDomainFindMany } = vi.hoisted(() => ({ pageDomainFindMany: vi.fn() }));

vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({
    funnel: { findFirst: async () => ({ id: 'f1', steps: [{ stepSlug: 'lp', pageId: 'lp' }, { stepSlug: 'co', pageId: 'co' }] }) },
    page: {
      findMany: async () => [
        { id: 'lp', type: 'LANDING', slug: 'lp' },
        { id: 'co', type: 'CHECKOUT', slug: 'checkout' },
      ],
    },
    pageDomain: { findMany: pageDomainFindMany },
  }),
}));
vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 't1' }));

import { setCache, setFunnelContextInCache, CACHE_TTL } from '@/lib/adapters/cache';
import { MemoryCacheAdapter } from '@/lib/adapters/cache/memory';
import { resolveFunnelRedirectTarget } from './funnel-redirect';

let cache: MemoryCacheAdapter;
let setSpy: MockInstance<MemoryCacheAdapter['set']>;

beforeEach(() => {
  vi.clearAllMocks();
  cache = new MemoryCacheAdapter();
  setSpy = vi.spyOn(cache, 'set');
  setCache(cache);
});

describe('upgrade window cache TTLs', () => {
  it('caches a /n target with hosts for the full redirect TTL', async () => {
    pageDomainFindMany.mockResolvedValue([{ pageId: 'co', domain: { host: 'b.com', isPrimary: false } }]);
    await resolveFunnelRedirectTarget('f1', 'lp');
    expect(setSpy.mock.calls[0][2]).toBe(CACHE_TTL.REDIRECT);
  });

  it('caches a /n target without hosts only for the not-found TTL', async () => {
    pageDomainFindMany.mockResolvedValue([]);
    const found = await resolveFunnelRedirectTarget('f1', 'lp');
    expect(found.ok && found.target.nextHosts).toEqual([]);
    expect(setSpy.mock.calls[0][2]).toBe(CACHE_TTL.NOT_FOUND);
  });

  it('caches a funnel context whose next step has no hosts only briefly', async () => {
    const base = { funnelId: 'f1', funnelPageType: 'LANDING', stepIndex: 0 };
    await setFunnelContextInCache('t1', 'lp', null, { ...base, nextSlug: 'checkout', nextHosts: [] });
    await setFunnelContextInCache('t1', 'lp', 'f1', { ...base, nextSlug: 'checkout', nextHosts: ['b.com'] });
    await setFunnelContextInCache('t1', 'ty', null, { ...base, nextSlug: null, nextHosts: [] });
    expect(setSpy.mock.calls.map((c) => c[2])).toEqual([CACHE_TTL.NOT_FOUND, CACHE_TTL.FUNNEL_CTX, CACHE_TTL.FUNNEL_CTX]);
  });
});
