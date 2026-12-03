import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 't1' }));

import { getCache, setCache, buildFunnelContextCacheKey } from '@/lib/adapters/cache';
import { MemoryCacheAdapter } from '@/lib/adapters/cache/memory';
import { buildFunnelRedirectCacheKey } from '@/lib/adapters/cache/page-host-keys';
import { Funnel } from '../../domain/funnel';
import { PrismaFunnelRepository } from './funnel-repository';
import { PageLockedError } from '@/lib/pages/page-lock';

const upsert = vi.fn(async () => ({}));
const findUnique = vi.fn(async (): Promise<{ steps: unknown } | null> => null);
const pageFindMany = vi.fn(async (): Promise<Array<{ id: string }>> => []);
const db = { funnel: { upsert, findUnique }, page: { findMany: pageFindMany } } as never;

function funnel(id: string): Funnel {
  return Funnel.rehydrate({
    id,
    name: 'F',
    steps: [{ stepSlug: 'lp', pageId: 'p1' }, { stepSlug: 'co', pageId: 'p2' }],
    transitions: [],
    publishState: 'draft',
    publishedPinnedPages: [],
    publishedVersion: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  setCache(new MemoryCacheAdapter());
});

describe('PrismaFunnelRepository.save cache invalidation', () => {
  it('drops the /n redirect entries of that funnel only, plus its pages funnel context', async () => {
    const cache = getCache();
    const mine = [buildFunnelRedirectCacheKey('t1', 'f1', 'lp'), buildFunnelRedirectCacheKey('t1', 'f1', 'co')];
    const kept = [buildFunnelRedirectCacheKey('t1', 'f2', 'lp'), buildFunnelRedirectCacheKey('t2', 'f1', 'lp')];
    const ctx = buildFunnelContextCacheKey('t1', 'p1', null);
    for (const k of [...mine, ...kept, ctx]) await cache.set(k, { x: 1 });

    await new PrismaFunnelRepository(db).save(funnel('f1'));

    expect(upsert).toHaveBeenCalledTimes(1);
    for (const k of mine) expect(await cache.get(k)).toBeNull();
    for (const k of kept) expect(await cache.get(k)).toEqual({ x: 1 });
    expect(await cache.get(ctx)).toBeNull();
  });
});

describe('PrismaFunnelRepository.save with a locked page', () => {
  const stored = { steps: [{ stepSlug: 'lp', pageId: 'p1' }, { stepSlug: 'co', pageId: 'p2' }] };

  function withSteps(steps: Array<{ stepSlug: string; pageId: string }>): Funnel {
    return Funnel.rehydrate({
      id: 'f1', name: 'F', steps, transitions: [], publishState: 'draft', publishedPinnedPages: [], publishedVersion: null,
    });
  }

  it('allows adding a step to a funnel holding a locked page', async () => {
    findUnique.mockResolvedValueOnce(stored);
    pageFindMany.mockImplementation(async () => []);
    await new PrismaFunnelRepository(db).save(withSteps([...stored.steps, { stepSlug: 'ty', pageId: 'p3' }]));
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it('rejects removing the locked page step without writing', async () => {
    findUnique.mockResolvedValueOnce(stored);
    pageFindMany.mockImplementation(async () => [{ id: 'p1' }]);
    await expect(new PrismaFunnelRepository(db).save(withSteps([stored.steps[1]]))).rejects.toBeInstanceOf(PageLockedError);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('skips the check for a new funnel', async () => {
    findUnique.mockResolvedValueOnce(null);
    await new PrismaFunnelRepository(db).save(withSteps([{ stepSlug: 'lp', pageId: 'p1' }]));
    expect(pageFindMany).not.toHaveBeenCalled();
    expect(upsert).toHaveBeenCalledTimes(1);
  });
});
