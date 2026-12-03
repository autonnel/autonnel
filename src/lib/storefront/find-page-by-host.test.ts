import { beforeEach, describe, expect, it, vi } from 'vitest';

interface FakePage {
  id: string;
  tenantId: string;
  name: string;
  slug: string;
  type: string;
  status: string;
  publishedData: unknown;
  htmlContent: string | null;
  editorType: string;
  settings: unknown;
  meta: unknown;
  createdAt: Date;
  links: Array<{ domainId: string; slug: string }>;
}

const { db } = vi.hoisted(() => ({
  db: {
    domains: [] as Array<{ id: string; host: string }>,
    pages: [] as FakePage[],
  },
}));

function matchesSlug(actual: string, cond: unknown): boolean {
  if (cond === undefined) return true;
  if (typeof cond === 'string') return actual === cond;
  return ((cond as { in: string[] }).in ?? []).includes(actual);
}

function matchesPage(p: FakePage, where: any): boolean {
  if (where.id !== undefined && p.id !== where.id) return false;
  if (where.status !== undefined && p.status !== where.status) return false;
  if (typeof where.type === 'string' && p.type !== where.type) return false;
  if (where.type?.notIn && where.type.notIn.includes(p.type)) return false;
  if (where.slug !== undefined && !matchesSlug(p.slug, where.slug)) return false;
  const some = where.domains?.some;
  if (some) {
    return p.links.some((l) => (some.domainId === undefined || l.domainId === some.domainId) && matchesSlug(l.slug, some.slug));
  }
  return true;
}

const pageFindFirst = vi.fn(async ({ where, orderBy }: any) => {
  const rows = db.pages.filter((p) => matchesPage(p, where));
  if (orderBy?.createdAt === 'asc') rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const row = rows[0];
  if (!row) return null;
  const { links: _links, ...rest } = row;
  return rest;
});
const pageCount = vi.fn(async ({ where }: any) => db.pages.filter((p) => matchesPage(p, where)).length);
const domainFindFirst = vi.fn(async ({ where }: any) => db.domains.find((d) => d.host === where.host) ?? null);

vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({
    page: { findFirst: pageFindFirst, count: pageCount },
    domain: { findFirst: domainFindFirst },
  }),
}));
vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 't1' }));

import { setCache, getCache } from '@/lib/adapters/cache';
import { MemoryCacheAdapter } from '@/lib/adapters/cache/memory';
import { buildPageCacheKeyByHostSlug, buildPageMissCacheKeyByHost } from '@/lib/adapters/cache/page-host-keys';
import {
  findPublishedPageByHost,
  findPublishedPageById,
  findPageByIdIncludingDrafts,
  countPublishedPagesOnHost,
} from './find-page-by-host';

let seq = 0;
function page(id: string, slug: string, domainIds: string[], over: Partial<FakePage> = {}): FakePage {
  seq += 1;
  return {
    id,
    tenantId: 't1',
    name: id,
    slug,
    type: 'CUSTOM',
    status: 'PUBLISHED',
    publishedData: { content: [] },
    htmlContent: null,
    editorType: 'PUCK',
    settings: null,
    meta: null,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, seq)),
    links: domainIds.map((domainId) => ({ domainId, slug })),
    ...over,
  };
}

beforeEach(() => {
  setCache(new MemoryCacheAdapter());
  db.domains = [
    { id: 'da', host: 'a.com' },
    { id: 'db', host: 'b.com' },
  ];
  db.pages = [];
  seq = 0;
  pageFindFirst.mockClear();
  pageCount.mockClear();
  domainFindFirst.mockClear();
});

describe('findPublishedPageByHost', () => {
  it('finds a page only on the host it is attached to', async () => {
    db.pages = [page('offer-a', 'offer', ['da'])];
    expect((await findPublishedPageByHost('a.com', 'offer'))?.id).toBe('offer-a');
    expect(await findPublishedPageByHost('b.com', 'offer')).toBeNull();
  });

  it('resolves the same slug on two hosts to each host own page', async () => {
    db.pages = [page('contact-a', 'contact-us', ['da']), page('contact-b', 'contact-us', ['db'])];
    expect((await findPublishedPageByHost('a.com', 'contact-us'))?.id).toBe('contact-a');
    expect((await findPublishedPageByHost('b.com', 'contact-us'))?.id).toBe('contact-b');
  });

  it('never serves a page attached only to another host at the root path', async () => {
    db.pages = [
      page('root-a', '/', ['da']),
      page('index-a', 'index', ['da']),
      page('custom-a', 'promo', ['da']),
      page('checkout-a', 'checkout', ['da'], { type: 'CHECKOUT' }),
    ];
    for (const slug of ['', '/']) {
      expect(await findPublishedPageByHost('b.com', slug)).toBeNull();
    }
    expect((await findPublishedPageByHost('a.com', '/'))?.id).toBe('root-a');
  });

  it('applies each root fallback within the host only', async () => {
    db.pages = [page('index-a', 'index', ['da']), page('custom-b', 'promo', ['db'])];
    expect((await findPublishedPageByHost('b.com', '/'))?.id).toBe('custom-b');
    db.pages = [page('custom-a', 'promo', ['da']), page('landing-b', 'offer', ['db'], { type: 'LANDING' })];
    expect((await findPublishedPageByHost('b.com', '/'))?.id).toBe('landing-b');
  });

  it('never makes a funnel-only step the homepage of a domain', async () => {
    db.pages = [
      page('checkout-b', 'checkout', ['db'], { type: 'CHECKOUT' }),
      page('thanks-b', 'thanks', ['db'], { type: 'THANKYOU' }),
    ];
    expect(await findPublishedPageByHost('b.com', '/')).toBeNull();
    expect((await findPublishedPageByHost('b.com', 'checkout'))?.id).toBe('checkout-b');
  });

  it('ignores unpublished pages', async () => {
    db.pages = [page('draft-a', 'offer', ['da'], { status: 'DRAFT' })];
    expect(await findPublishedPageByHost('a.com', 'offer')).toBeNull();
  });

  it('returns null for an unknown host without querying pages', async () => {
    db.pages = [page('offer-a', 'offer', ['da'])];
    expect(await findPublishedPageByHost('unknown.com', 'offer')).toBeNull();
    expect(await findPublishedPageByHost('unknown.com', '/')).toBeNull();
    expect(pageFindFirst).not.toHaveBeenCalled();
  });

  it('caches a hit under a key that contains the host', async () => {
    db.pages = [page('offer-a', 'offer', ['da'])];
    await findPublishedPageByHost('a.com', 'offer');
    expect(await getCache().get(buildPageCacheKeyByHostSlug('t1', 'a.com', 'offer'))).toMatchObject({ id: 'offer-a' });
    expect(await getCache().get(buildPageCacheKeyByHostSlug('t1', 'b.com', 'offer'))).toBeNull();

    pageFindFirst.mockClear();
    expect((await findPublishedPageByHost('a.com', 'offer'))?.id).toBe('offer-a');
    expect(pageFindFirst).not.toHaveBeenCalled();
  });

  it('negative-caches a miss per host so another host is unaffected', async () => {
    db.pages = [page('offer-b', 'offer', ['db'])];
    expect(await findPublishedPageByHost('a.com', 'offer')).toBeNull();
    expect(await getCache().get(buildPageMissCacheKeyByHost('t1', 'a.com', 'offer'))).toBe(true);
    expect((await findPublishedPageByHost('b.com', 'offer'))?.id).toBe('offer-b');
  });

  it('does not negative-cache the root path', async () => {
    expect(await findPublishedPageByHost('a.com', '/')).toBeNull();
    expect(await getCache().get(buildPageMissCacheKeyByHost('t1', 'a.com', '/'))).toBeNull();
  });

  it('collapses concurrent lookups for the same host and slug', async () => {
    db.pages = [page('offer-a', 'offer', ['da']), page('offer-b', 'offer', ['db'])];
    const [a1, a2, b] = await Promise.all([
      findPublishedPageByHost('a.com', 'offer'),
      findPublishedPageByHost('a.com', 'offer'),
      findPublishedPageByHost('b.com', 'offer'),
    ]);
    expect([a1?.id, a2?.id, b?.id]).toEqual(['offer-a', 'offer-a', 'offer-b']);
    expect(pageFindFirst).toHaveBeenCalledTimes(2);
  });

  it('lowercases the host', async () => {
    db.pages = [page('offer-a', 'offer', ['da'])];
    expect((await findPublishedPageByHost('A.COM', 'offer'))?.id).toBe('offer-a');
  });
});

describe('findPublishedPageById', () => {
  it('returns a published page regardless of domain and skips drafts', async () => {
    db.pages = [page('safe', 'safe', []), page('draft', 'draft', [], { status: 'DRAFT' })];
    expect((await findPublishedPageById('safe'))?.id).toBe('safe');
    expect(await findPublishedPageById('draft')).toBeNull();
  });
});

describe('findPageByIdIncludingDrafts', () => {
  it('returns drafts by id', async () => {
    db.pages = [page('draft', 'offer', ['da'], { status: 'DRAFT' })];
    expect((await findPageByIdIncludingDrafts('draft'))?.id).toBe('draft');
    expect(await findPageByIdIncludingDrafts('missing')).toBeNull();
  });
});

describe('countPublishedPagesOnHost', () => {
  it('counts only published pages attached to the host', async () => {
    db.pages = [
      page('a1', 'one', ['da']),
      page('a2', 'two', ['da', 'db']),
      page('a3', 'three', ['da'], { status: 'DRAFT' }),
    ];
    expect(await countPublishedPagesOnHost('a.com')).toBe(2);
    expect(await countPublishedPagesOnHost('b.com')).toBe(1);
  });

  it('is zero for an unknown host without counting', async () => {
    db.pages = [page('a1', 'one', ['da'])];
    expect(await countPublishedPagesOnHost('unknown.com')).toBe(0);
    expect(pageCount).not.toHaveBeenCalled();
  });
});
