import { beforeEach, describe, expect, it, vi } from 'vitest';

const { funnelFindMany, pageFindMany, attachedFindFirst, cache, entryUrls } = vi.hoisted(() => {
  const store = new Map<string, unknown>();
  return {
    entryUrls: {} as Record<string, string>,
    funnelFindMany: vi.fn(),
    pageFindMany: vi.fn(),
    attachedFindFirst: vi.fn(),
    cache: {
      store,
      get: async (key: string) => store.get(key) ?? null,
      set: vi.fn(async (key: string, value: unknown, _ttl?: number) => void store.set(key, value)),
      delete: async (key: string) => void store.delete(key),
      deletePattern: async (pattern: string) => {
        for (const key of [...store.keys()]) if (key.startsWith(pattern.slice(0, -1))) store.delete(key);
      },
    },
  };
});

vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({ funnel: { findMany: funnelFindMany }, domain: { findFirst: async ({ where }: any) => (where.host === 'admin.dev' ? null : { id: 'd' }) }, page: { findMany: pageFindMany }, pageDomain: { findFirst: attachedFindFirst } }),
}));
vi.mock('./sibling-hosts', () => ({ loadPageEntryUrls: async (ids: string[]) => new Map(ids.filter((id) => entryUrls[id]).map((id) => [id, entryUrls[id]])) }));
vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 't1' }));
vi.mock('@/lib/adapters/cache', async (original) => ({ ...(await original<typeof import('@/lib/adapters/cache')>()), getCache: () => cache }));

import { findFunnelEntryByUrl } from './funnel-url-lookup';
import { invalidateFunnelUrls } from '@/lib/adapters/cache/page-host-keys';

const FUNNEL = { id: 'f1', urlDomainId: 'd1', steps: [{ pageId: 'ty' }, { pageId: 'co' }, { pageId: 'lp' }] };
const TYPES = [{ id: 'ty', type: 'THANKYOU' }, { id: 'co', type: 'CHECKOUT', status: 'PUBLISHED' }, { id: 'lp', type: 'CUSTOM' }];

beforeEach(() => {
  cache.store.clear();
  cache.set.mockClear();
  delete entryUrls.co;
  funnelFindMany.mockReset().mockResolvedValue([FUNNEL]);
  pageFindMany.mockReset().mockResolvedValue(TYPES);
  attachedFindFirst.mockReset().mockResolvedValue(null);
});

describe('findFunnelEntryByUrl', () => {
  it('finds the first page in workflow order, by lowercased host and exact path', async () => {
    expect(await findFunnelEntryByUrl('Shop.com', 'sale')).toEqual({ funnelId: 'f1', pageId: 'lp' });
    expect(funnelFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { urlPath: 'sale', OR: [{ urlDomain: { host: 'shop.com' } }, { urlDomainId: null }] } }));
    // A landing page need not be attached to the domain.
    expect(attachedFindFirst).not.toHaveBeenCalled();
  });

  it('never looks up the domain root or paths no funnel URL can have', async () => {
    for (const slug of ['', '/', 'a b', 'wp-login.php', '%00']) expect(await findFunnelEntryByUrl('shop.com', slug)).toBeNull();
    expect(funnelFindMany).not.toHaveBeenCalled();
  });

  it('is nothing for a funnel without a landing or checkout page', async () => {
    pageFindMany.mockResolvedValue([TYPES[0]]);
    expect(await findFunnelEntryByUrl('shop.com', 'sale')).toBeNull();
  });

  it('opens a checkout only on a domain it is attached to', async () => {
    pageFindMany.mockResolvedValue(TYPES.slice(0, 2));
    expect(await findFunnelEntryByUrl('shop.com', 'sale')).toBeNull();
    cache.store.clear();
    attachedFindFirst.mockResolvedValue({ id: 'pd1' });
    expect(await findFunnelEntryByUrl('shop.com', 'sale')).toEqual({ funnelId: 'f1', pageId: 'co' });
    expect(attachedFindFirst).toHaveBeenLastCalledWith(expect.objectContaining({ where: { pageId: 'co', domain: { host: 'shop.com' } } }));
  });

  it('sends visitors to the checkout on its own domain when it became the first page elsewhere', async () => {
    pageFindMany.mockResolvedValue(TYPES.slice(0, 2));
    entryUrls.co = 'https://pay.com/co';
    const entry = { funnelId: 'f1', pageId: 'co', redirectTo: 'https://pay.com/co' };
    expect(await findFunnelEntryByUrl('shop.com', 'sale')).toEqual(entry);
    expect(await findFunnelEntryByUrl('shop.com', 'sale')).toEqual(entry);
    expect(funnelFindMany).toHaveBeenCalledTimes(1);
  });

  it('reads past the cache and refreshes it when asked', async () => {
    await findFunnelEntryByUrl('shop.com', 'sale');
    funnelFindMany.mockResolvedValue([{ ...FUNNEL, steps: [{ pageId: 'lp2' }] }]);
    pageFindMany.mockResolvedValue([{ id: 'lp2', type: 'CUSTOM' }]);
    expect(await findFunnelEntryByUrl('shop.com', 'sale', { fresh: true })).toEqual({ funnelId: 'f1', pageId: 'lp2' });
    expect(await findFunnelEntryByUrl('shop.com', 'sale')).toEqual({ funnelId: 'f1', pageId: 'lp2' });
  });

  it('caches hits and misses until invalidated', async () => {
    await findFunnelEntryByUrl('shop.com', 'sale');
    await findFunnelEntryByUrl('shop.com', 'sale');
    funnelFindMany.mockResolvedValue([]);
    expect(await findFunnelEntryByUrl('shop.com', 'other')).toBeNull();
    expect(await findFunnelEntryByUrl('shop.com', 'other')).toBeNull();
    expect(funnelFindMany).toHaveBeenCalledTimes(2);

    await invalidateFunnelUrls('t1');
    expect(await findFunnelEntryByUrl('shop.com', 'sale')).toBeNull();
  });

  describe('a URL that follows the first page', () => {
    beforeEach(() => {
      funnelFindMany.mockResolvedValue([{ ...FUNNEL, urlDomainId: null }]);
      pageFindMany.mockResolvedValue([{ id: 'lp', type: 'CUSTOM', status: 'PUBLISHED' }]);
      entryUrls.lp = 'https://new.com/lp';
    });

    it('opens on a domain the page is attached to', async () => {
      attachedFindFirst.mockResolvedValue({ id: 'pd1' });
      expect(await findFunnelEntryByUrl('shop.com', 'sale')).toEqual({ funnelId: 'f1', pageId: 'lp' });
    });

    it('sends visitors on after the page left the domain', async () => {
      expect(await findFunnelEntryByUrl('shop.com', 'sale')).toEqual({ funnelId: 'f1', pageId: 'lp', redirectTo: 'https://new.com/lp' });
    });

    it('is nothing on a host that is not a store domain', async () => {
      expect(await findFunnelEntryByUrl('admin.dev', 'sale')).toBeNull();
    });

    it('gives way to a funnel that fixed this address', async () => {
      funnelFindMany.mockResolvedValue([{ ...FUNNEL, id: 'f0', urlDomainId: null }, FUNNEL]);
      expect((await findFunnelEntryByUrl('shop.com', 'sale'))?.funnelId).toBe('f1');
    });
  });
});
