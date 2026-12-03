import { describe, it, expect, beforeEach, vi } from 'vitest';
import { setCache } from '@/lib/adapters/cache';
import { MemoryCacheAdapter } from '@/lib/adapters/cache/memory';
import {
  buildFunnelContextCacheKey,
  getFunnelContextFromCache,
  setFunnelContextInCache,
  invalidateFunnelContextForPage,
  type FunnelContextCacheData,
} from '@/lib/adapters/cache';

let cache: MemoryCacheAdapter;
beforeEach(() => { cache = new MemoryCacheAdapter(); setCache(cache); });

const ctx: FunnelContextCacheData = {
  nextSlug: 'checkout', nextHosts: ['a.com'], funnelId: 'f1', funnelPageType: 'CHECKOUT', stepIndex: 0,
};

describe('funnel context cache', () => {
  it('keys by tenant + page + query funnel (none when null)', async () => {
    expect(buildFunnelContextCacheKey('default', 'p1', null)).toBe('funnelctx3:default:p1:none');
    expect(buildFunnelContextCacheKey('default', 'p1', 'f1')).toBe('funnelctx3:default:p1:f1');
  });

  it('round-trips', async () => {
    await setFunnelContextInCache('default', 'p1', null, ctx);
    expect(await getFunnelContextFromCache('default', 'p1', null)).toEqual(ctx);
  });

  it('invalidateFunnelContextForPage clears every query-funnel variant of that page', async () => {
    await setFunnelContextInCache('default', 'p1', null, ctx);
    await setFunnelContextInCache('default', 'p1', 'f1', ctx);
    await setFunnelContextInCache('default', 'p2', null, ctx);
    await invalidateFunnelContextForPage('default', 'p1');
    expect(await getFunnelContextFromCache('default', 'p1', null)).toBeNull();
    expect(await getFunnelContextFromCache('default', 'p1', 'f1')).toBeNull();
    expect(await getFunnelContextFromCache('default', 'p2', null)).toEqual(ctx);
  });
});

describe('funnel context cache lifetime outside a funnel', () => {
  it('keeps contexts without a funnel for minutes, not the funnel TTL', async () => {
    const { setCache, setFunnelContextInCache } = await import('@/lib/adapters/cache');
    const set = vi.fn(async (_key: string, _value: unknown, _ttl?: number) => {});
    setCache({ get: vi.fn(), set, delete: vi.fn(), deletePattern: vi.fn() } as any);
    await setFunnelContextInCache('t', 'co', null, { nextSlug: null, nextHosts: [], funnelId: null, funnelPageType: null, stepIndex: 0 });
    await setFunnelContextInCache('t', 'lp', null, { nextSlug: 'co', nextHosts: ['a.test'], funnelId: 'f1', funnelPageType: 'CUSTOM', stepIndex: 0 });
    expect(set.mock.calls[0][2]).toBe(300);
    expect(set.mock.calls[1][2]).toBe(12 * 60 * 60);
  });
});
