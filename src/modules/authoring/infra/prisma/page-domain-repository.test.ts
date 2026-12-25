import { describe, it, expect, vi } from 'vitest';
import { PrismaPageDomainRepository, syncPageDefaults } from './page-domain-repository';
import { PageLockedError } from '@/lib/pages/page-lock';

function delegates() {
  return {
    findMany: vi.fn().mockResolvedValue([]),
    deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    createMany: vi.fn().mockResolvedValue({ count: 0 }),
  };
}

function makeDb() {
  const tx = { pageDomain: delegates() };
  const db = {
    pageDomain: delegates(),
    page: { findMany: vi.fn().mockResolvedValue([]) },
    domain: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null) },
    funnel: { findMany: vi.fn().mockResolvedValue([]) },
    $transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>, _opts?: { timeout?: number }) => fn(db)),
  };
  return { db, tx, repo: new PrismaPageDomainRepository(db as never, 't1') };
}

const at = (s: string) => new Date(`2026-01-0${s}T00:00:00Z`);

describe('PrismaPageDomainRepository', () => {
  it('listForPages orders by createdAt then id and fills empty lists', async () => {
    const { db, repo } = makeDb();
    db.pageDomain.findMany.mockResolvedValue([
      { pageId: 'p1', createdAt: at('1'), domain: { id: 'd1', host: 'a.com', isPrimary: false } },
      { pageId: 'p1', createdAt: at('2'), domain: { id: 'd2', host: 'b.com', isPrimary: true } },
    ]);
    const map = await repo.listForPages(['p1', 'p2']);
    expect(db.pageDomain.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { pageId: { in: ['p1', 'p2'] } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    );
    expect(map.get('p1')).toEqual([
      { id: 'd1', host: 'a.com', isPrimary: false, attachedAt: at('1') },
      { id: 'd2', host: 'b.com', isPrimary: true, attachedAt: at('2') },
    ]);
    expect(map.get('p2')).toEqual([]);
  });

  it('listForPages skips the query for no ids', async () => {
    const { db, repo } = makeDb();
    expect((await repo.listForPages([])).size).toBe(0);
    expect(db.pageDomain.findMany).not.toHaveBeenCalled();
  });

  it('listDomains returns page counts', async () => {
    const { db, repo } = makeDb();
    db.domain.findMany.mockResolvedValue([{ id: 'd1', host: 'a.com', isPrimary: true, _count: { pages: 3 } }]);
    expect(await repo.listDomains()).toEqual([{ id: 'd1', host: 'a.com', isPrimary: true, pageCount: 3 }]);
  });

  it('defaultDomainId prefers the primary, then the earliest domain, else null', async () => {
    const { db, repo } = makeDb();
    expect(await repo.defaultDomainId()).toBeNull();
    db.domain.findFirst.mockResolvedValue({ id: 'd9' });
    expect(await repo.defaultDomainId()).toBe('d9');
    expect(db.domain.findFirst).toHaveBeenCalledWith({
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
  });

  it('findSlugConflicts filters by slug, domains and excluded page', async () => {
    const { db, repo } = makeDb();
    db.pageDomain.findMany.mockResolvedValue([{ domain: { host: 'b.com' }, page: { name: 'Other' } }]);
    const res = await repo.findSlugConflicts('home', ['d1', 'd2'], 'p1');
    expect(db.pageDomain.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { slug: 'home', domainId: { in: ['d1', 'd2'] }, pageId: { not: 'p1' } } }),
    );
    expect(res).toEqual([{ host: 'b.com', pageName: 'Other' }]);
    expect(await repo.findSlugConflicts('home', [])).toEqual([]);
  });

  it('findSlugConflicts also reports a funnel URL at that address', async () => {
    const { db, repo } = makeDb();
    db.funnel.findMany.mockResolvedValue([{ name: 'Sale', urlDomain: { host: 'a.com' } }]);
    expect(await repo.findSlugConflicts('home', ['d1'], 'p1')).toEqual([{ host: 'a.com', funnelName: 'Sale' }]);
    expect(db.funnel.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { urlPath: 'home', OR: [{ urlDomainId: { in: ['d1'] } }, { urlDomainId: null }] } }));
  });

  it('attach leaves out a page whose slug is a funnel URL on the domain', async () => {
    const { db, repo } = makeDb();
    db.page.findMany.mockResolvedValue([{ id: 'p1', slug: 'sale', name: 'Sale page' }]);
    db.funnel.findMany.mockResolvedValue([{ name: 'Sale', urlPath: 'sale' }]);
    expect(await repo.attach('d1', ['p1'])).toEqual({
      attached: [], conflicts: [{ pageId: 'p1', slug: 'sale', pageName: '', funnelName: 'Sale' }],
    });
    expect(db.pageDomain.createMany).not.toHaveBeenCalled();
  });

  it('funnelUrlDomain counts only a complete URL', async () => {
    const { db, repo } = makeDb();
    const find = vi.fn().mockResolvedValue({ urlPath: 'x', urlDomain: { id: 'd1', host: 'a.com' } });
    (db.funnel as never as { findFirst: unknown }).findFirst = find;
    expect(await repo.funnelUrlDomain('f1')).toEqual({ id: 'd1', host: 'a.com' });
    find.mockResolvedValue({ urlPath: null, urlDomain: { id: 'd1', host: 'a.com' } });
    expect(await repo.funnelUrlDomain('f1')).toBeNull();
  });

  it('attach creates free pages and reports conflicts without failing the batch', async () => {
    const { db, repo } = makeDb();
    db.page.findMany.mockResolvedValue([
      { id: 'p1', slug: 'home', name: 'Home' },
      { id: 'p2', slug: 'contact', name: 'Contact' },
      { id: 'p3', slug: 'about', name: 'About' },
      { id: 'p4', slug: 'about', name: 'About 2' },
    ]);
    db.pageDomain.findMany
      .mockResolvedValueOnce([{ pageId: 'px', slug: 'home', page: { name: 'Other home' } }])
      .mockResolvedValueOnce([{ pageId: 'p2' }, { pageId: 'p3' }]);
    const res = await repo.attach('d1', ['p1', 'p2', 'p3', 'p4']);
    expect(db.pageDomain.createMany).toHaveBeenCalledWith({
      data: [
        { tenantId: 't1', pageId: 'p2', domainId: 'd1', slug: 'contact' },
        { tenantId: 't1', pageId: 'p3', domainId: 'd1', slug: 'about' },
      ],
      skipDuplicates: true,
    });
    expect(res.attached).toEqual(['p2', 'p3']);
    expect(res.conflicts).toEqual([
      { pageId: 'p1', slug: 'home', pageName: 'Other home' },
      { pageId: 'p4', slug: 'about', pageName: 'About' },
    ]);
  });

  it('attach reports a page lost to a concurrent insert as a conflict', async () => {
    const { db, repo } = makeDb();
    db.page.findMany.mockResolvedValue([{ id: 'p1', slug: 'home', name: 'Home' }]);
    db.pageDomain.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ pageId: 'px', slug: 'home', page: { name: 'Racer' } }]);
    const res = await repo.attach('d1', ['p1']);
    expect(res).toEqual({ attached: [], conflicts: [{ pageId: 'p1', slug: 'home', pageName: 'Racer' }] });
  });

  it('detach deletes the rows of the given pages on the domain', async () => {
    const { db, repo } = makeDb();
    await repo.detach('d1', ['p1', 'p2']);
    expect(db.pageDomain.deleteMany).toHaveBeenCalledWith({ where: { domainId: 'd1', pageId: { in: ['p1', 'p2'] } } });
  });

  it('detach of the default re-picks a default in the same transaction', async () => {
    const { db, repo } = makeDb();
    db.pageDomain.findMany.mockResolvedValue([
      { pageId: 'p1', domainId: 'd2', isDefault: false, createdAt: at('1'), domain: { isPrimary: false } },
      { pageId: 'p1', domainId: 'd3', isDefault: false, createdAt: at('2'), domain: { isPrimary: true } },
    ]);
    await repo.detach('d1', ['p1']);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.pageDomain.updateMany).toHaveBeenCalledWith({ where: { OR: [{ pageId: 'p1', domainId: 'd3' }] }, data: { isDefault: true } });
  });

  it('attach makes the domain the default of a page that had none, in one transaction', async () => {
    const { db, repo } = makeDb();
    db.page.findMany.mockResolvedValue([{ id: 'p1', slug: 'home', name: 'Home' }]);
    db.pageDomain.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ pageId: 'p1' }])
      .mockResolvedValueOnce([{ pageId: 'p1', domainId: 'd1', isDefault: false, createdAt: at('1'), domain: { isPrimary: false } }]);
    expect((await repo.attach('d1', ['p1'])).attached).toEqual(['p1']);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.$transaction.mock.calls[0][1]).toEqual({ timeout: 15000 });
    expect(db.pageDomain.updateMany).toHaveBeenCalledWith({ where: { OR: [{ pageId: 'p1', domainId: 'd1' }] }, data: { isDefault: true } });
  });

  it('attaching 200 pages issues a fixed number of default writes', async () => {
    const { db, repo } = makeDb();
    const ids = Array.from({ length: 200 }, (_, i) => `p${i}`);
    db.page.findMany.mockResolvedValue(ids.map((id) => ({ id, slug: id, name: id })));
    db.pageDomain.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(ids.map((pageId) => ({ pageId })))
      .mockResolvedValueOnce(
        ids.map((pageId) => ({ pageId, domainId: 'd1', isDefault: false, createdAt: at('1'), domain: { isPrimary: false } })),
      );
    expect((await repo.attach('d1', ids)).attached).toHaveLength(200);
    expect(db.pageDomain.updateMany).toHaveBeenCalledTimes(2);
    expect(db.pageDomain.findMany).toHaveBeenCalledTimes(3);
    expect(db.pageDomain.updateMany.mock.calls[1][0].where.OR).toHaveLength(200);
  });

  it('repairDefaults fixes pages with domains but no default', async () => {
    const { db, repo } = makeDb();
    db.page.findMany.mockResolvedValue([{ id: 'p1' }]);
    db.pageDomain.findMany.mockResolvedValue([
      { pageId: 'p1', domainId: 'd2', isDefault: false, createdAt: at('1'), domain: { isPrimary: false } },
    ]);
    expect(await repo.repairDefaults()).toBe(1);
    expect(db.$transaction.mock.calls[0][1]).toEqual({ timeout: 15000 });
    expect(db.page.findMany).toHaveBeenCalledWith({
      where: { domains: { some: {}, none: { isDefault: true } } },
      select: { id: true },
    });
    expect(db.pageDomain.updateMany).toHaveBeenCalledWith({ where: { OR: [{ pageId: 'p1', domainId: 'd2' }] }, data: { isDefault: true } });
  });

  it('funnelCoveragePages returns every funnel holding the page with uppercase types and domains', async () => {
    const { db, repo } = makeDb();
    db.funnel.findMany.mockResolvedValue([
      { name: 'Main', steps: [{ pageId: 'co' }, { pageId: 'up' }] },
      { name: 'Unrelated', steps: [{ pageId: 'zz' }] },
    ]);
    db.page.findMany.mockResolvedValue([
      { id: 'co', name: 'Checkout', type: 'checkout' },
      { id: 'up', name: 'Upsell', type: 'UPSELL' },
    ]);
    db.pageDomain.findMany.mockResolvedValue([
      { pageId: 'co', createdAt: at('1'), domain: { id: 'd1', host: 'a.com', isPrimary: true } },
    ]);
    const res = await repo.funnelCoveragePages('up');
    expect(res).toEqual([
      {
        funnelName: 'Main', urlDomain: null,
        pages: [
          { id: 'co', name: 'Checkout', type: 'CHECKOUT', domains: [{ id: 'd1', host: 'a.com', isPrimary: true, attachedAt: at('1') }] },
          { id: 'up', name: 'Upsell', type: 'UPSELL', domains: [] },
        ],
      },
    ]);
  });
});

describe('syncPageDefaults', () => {
  const r = (pageId: string, domainId: string, isDefault: boolean, day: string, isPrimary = false) => ({
    pageId,
    domainId,
    isDefault,
    createdAt: at(day),
    domain: { isPrimary },
  });

  it('marks exactly one default per page: preferred, else current, else primary, else earliest', async () => {
    const client = { pageDomain: delegates() };
    client.pageDomain.findMany.mockResolvedValue([
      r('p1', 'd1', true, '1'),
      r('p1', 'd2', false, '2'),
      r('p2', 'd1', true, '1'),
      r('p2', 'd2', true, '2'),
      r('p3', 'd1', false, '2'),
      r('p3', 'd2', false, '3', true),
      r('p4', 'd3', false, '3'),
      r('p4', 'd1', false, '1'),
    ]);
    const changed = await syncPageDefaults(client as never, ['p1', 'p2', 'p3', 'p4', 'p5'], new Map([['p1', 'd2']]));
    expect(changed).toBe(4);
    expect(client.pageDomain.updateMany.mock.calls.map((c) => c[0])).toEqual([
      { where: { pageId: { in: ['p1', 'p2', 'p3', 'p4'] }, isDefault: true }, data: { isDefault: false } },
      {
        where: {
          OR: [
            { pageId: 'p1', domainId: 'd2' },
            { pageId: 'p2', domainId: 'd1' },
            { pageId: 'p3', domainId: 'd2' },
            { pageId: 'p4', domainId: 'd1' },
          ],
        },
        data: { isDefault: true },
      },
    ]);
  });

  it('writes nothing when the single default already matches', async () => {
    const client = { pageDomain: delegates() };
    client.pageDomain.findMany.mockResolvedValue([r('p1', 'd1', true, '1'), r('p1', 'd2', false, '2', true)]);
    expect(await syncPageDefaults(client as never, ['p1'])).toBe(0);
    expect(client.pageDomain.updateMany).not.toHaveBeenCalled();
  });

  it('skips the query for no pages', async () => {
    const client = { pageDomain: delegates() };
    expect(await syncPageDefaults(client as never, [])).toBe(0);
    expect(client.pageDomain.findMany).not.toHaveBeenCalled();
  });
});

describe('PrismaPageDomainRepository page lock', () => {
  it('rejects attaching a domain when a target page is locked', async () => {
    const { db, repo } = makeDb();
    db.page.findMany.mockResolvedValue([
      { id: 'p1', slug: 'a', name: 'A', lockedAt: null },
      { id: 'p2', slug: 'b', name: 'B', lockedAt: new Date() },
    ]);
    await expect(repo.attach('d1', ['p1', 'p2'])).rejects.toBeInstanceOf(PageLockedError);
    expect(db.pageDomain.createMany).not.toHaveBeenCalled();
  });

  it('rejects detaching a domain from a locked page', async () => {
    const { db, repo } = makeDb();
    db.page.findMany.mockImplementation(async (args: { where: { lockedAt?: unknown } }) =>
      args.where.lockedAt ? [{ id: 'p2' }] : [],
    );
    await expect(repo.detach('d1', ['p2'])).rejects.toBeInstanceOf(PageLockedError);
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});
