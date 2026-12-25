import { beforeEach, describe, expect, it, vi } from 'vitest';

const { funnelFindMany, pageFindMany, store } = vi.hoisted(() => ({
  funnelFindMany: vi.fn(),
  pageFindMany: vi.fn(),
  store: new Map<string, unknown>(),
}));

vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({ funnel: { findMany: funnelFindMany }, page: { findMany: pageFindMany } }),
}));
vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 't1' }));
vi.mock('@/lib/adapters/cache', () => ({
  CACHE_TTL: { TEMPORARY: 60 },
  getCache: () => ({
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: unknown) => void store.set(key, value),
  }),
}));

import { loadEntryFunnelIds, resolveRequestFunnel } from './entry-funnels';

const CHECKOUT_FIRST = [{ stepSlug: 'pay', pageId: 'checkout' }, { stepSlug: 'lp', pageId: 'landing' }];

beforeEach(() => {
  store.clear();
  funnelFindMany.mockReset();
  pageFindMany.mockReset();
  pageFindMany.mockResolvedValue([
    { id: 'checkout', type: 'CHECKOUT' },
    { id: 'landing', type: 'CUSTOM' },
  ]);
});

describe('resolveRequestFunnel', () => {
  it('is the only funnel the page starts, whatever the query says', () => {
    expect(resolveRequestFunnel(['f1'], null)).toBe('f1');
    expect(resolveRequestFunnel(['f1'], 'junk')).toBe('f1');
  });

  it('needs the query to tell funnels sharing a first page apart', () => {
    expect(resolveRequestFunnel(['f1', 'f2'], 'f2')).toBe('f2');
    expect(resolveRequestFunnel(['f1', 'f2'], null)).toBeNull();
    expect(resolveRequestFunnel(['f1', 'f2'], 'junk')).toBeNull();
  });

  it('is null for a page that starts no funnel', () => {
    expect(resolveRequestFunnel([], 'f1')).toBeNull();
  });
});

describe('loadEntryFunnelIds', () => {
  it('follows workflow order, not the stored step order', async () => {
    funnelFindMany.mockResolvedValue([{ id: 'f1', steps: CHECKOUT_FIRST }]);
    expect(await loadEntryFunnelIds('landing')).toEqual(['f1']);
    expect(await loadEntryFunnelIds('checkout')).toEqual([]);
  });

  it('returns every funnel the page starts, oldest first', async () => {
    funnelFindMany.mockResolvedValue([{ id: 'old', steps: CHECKOUT_FIRST }, { id: 'new', steps: CHECKOUT_FIRST }]);
    expect(await loadEntryFunnelIds('landing')).toEqual(['old', 'new']);
    expect(funnelFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { steps: { array_contains: [{ pageId: 'landing' }] } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }));
  });

  it('caches results, empty ones included', async () => {
    funnelFindMany.mockResolvedValue([]);
    expect(await loadEntryFunnelIds('solo')).toEqual([]);
    expect(await loadEntryFunnelIds('solo')).toEqual([]);
    expect(funnelFindMany).toHaveBeenCalledTimes(1);
    expect([...store.keys()]).toEqual(['funnelentry1:t1:solo']);
  });
});
