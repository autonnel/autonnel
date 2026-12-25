import { describe, expect, it, vi } from 'vitest';
import { PrismaFunnelUrls } from './funnel-url.repository';

interface World {
  onDomain?: Array<{ slug: string; page: { name: string } }>;
  otherFunnel?: { name: string } | null;
  steps?: Array<{ pageId: string }>;
  pages?: Array<{ id: string; name: string; type: string; domainIds: string[] }>;
  gap?: { pageName: string; missing: string[] } | null;
}

function make(w: World = {}) {
  const db = {
    domain: { findFirst: vi.fn(async ({ where }: any) => (where.host === 'shop.com' ? { id: 'd1', host: 'shop.com' } : null)) },
    pageDomain: { findFirst: vi.fn(async () => w.onDomain?.[0] ?? null) },
    funnel: {
      findFirst: vi.fn(async ({ where }: any) => (where.urlPath ? w.otherFunnel ?? null : { steps: w.steps ?? [] })),
    },
    page: {
      findMany: vi.fn(async () =>
        (w.pages ?? []).map((p) => ({ id: p.id, name: p.name, type: p.type, domains: p.domainIds.map((id) => ({ domainId: id })) }))),
    },
  };
  const arms = { gapForFunnelUrl: vi.fn(async () => w.gap ?? null) };
  const changed = vi.fn(async () => undefined);
  return { db, arms, changed, sut: new PrismaFunnelUrls(db as never, arms, changed) };
}

const input = { domain: 'Shop.com', path: '/sale/' };

describe('PrismaFunnelUrls.resolve', () => {
  it('returns the stored form', async () => {
    const { sut, db } = make();
    expect(await sut.resolve(input, 'f1')).toEqual({ domainId: 'd1', path: 'sale' });
    expect(db.pageDomain.findFirst.mock.calls[0]).toMatchObject([{ where: { domainId: 'd1', slug: { in: ['sale', '/sale'] } } }]);
    expect(db.funnel.findFirst.mock.calls[0]).toMatchObject([{ where: { urlPath: 'sale', OR: [{ urlDomainId: 'd1' }, { urlDomainId: null }], id: { not: 'f1' } } }]);
  });

  it('stores only a path, free on every domain, when it follows the first page', async () => {
    const { sut, db, arms } = make();
    expect(await sut.resolve({ path: '/sale/' }, 'f1')).toEqual({ domainId: null, path: 'sale' });
    expect(db.pageDomain.findFirst.mock.calls[0]).toEqual([{ where: { slug: { in: ['sale', '/sale'] } }, select: { page: { select: { name: true } } } }]);
    expect(db.funnel.findFirst.mock.calls[0]).toEqual([{ where: { urlPath: 'sale', id: { not: 'f1' } }, select: { name: true } }]);
    expect(arms.gapForFunnelUrl).not.toHaveBeenCalled();
    await expect(make({ onDomain: [{ slug: 'sale', page: { name: 'LP' } }] }).sut.resolve({ path: 'sale' }, 'f1')).rejects.toMatchObject({ status: 409 });
  });

  it('refuses an unknown domain', async () => {
    await expect(make().sut.resolve({ domain: 'nope.com', path: 'sale' }, 'f1')).rejects.toMatchObject({ status: 400, message: 'Unknown domain "nope.com"' });
  });

  it('refuses anything that is not a domain and a path', async () => {
    for (const bad of ['', 'https://shop.com/sale', {}, { domain: 'shop.com' }, false]) {
      await expect(make().sut.resolve(bad as never, 'f1')).rejects.toMatchObject({ status: 400 });
    }
  });

  it('names the page or funnel that holds the address', async () => {
    await expect(make({ onDomain: [{ slug: 'sale', page: { name: 'Draft LP' } }] }).sut.resolve(input, 'f1')).rejects.toMatchObject({
      status: 409, message: 'shop.com/sale is already the address of page "Draft LP"',
    });
    await expect(make({ otherFunnel: { name: 'Other' } }).sut.resolve(input, 'f1')).rejects.toMatchObject({
      status: 409, message: 'shop.com/sale is already the URL of funnel "Other"',
    });
  });

  it('requires the domain on a checkout that opens the funnel', async () => {
    const steps = [{ pageId: 'ty' }, { pageId: 'co' }];
    const pages = (domainIds: string[]) => [
      { id: 'ty', name: 'Thanks', type: 'THANKYOU', domainIds: [] },
      { id: 'co', name: 'Pay', type: 'CHECKOUT', domainIds },
    ];
    await expect(make({ steps, pages: pages(['d2']) }).sut.resolve(input, 'f1')).rejects.toMatchObject({ status: 400, message: expect.stringContaining('"Pay"') });
    await expect(make({ steps, pages: pages(['d1']) }).sut.resolve(input, 'f1')).resolves.toBeTruthy();
  });

  it('lets a landing page open the funnel from a domain it is not attached to', async () => {
    const w = { steps: [{ pageId: 'lp' }], pages: [{ id: 'lp', name: 'LP', type: 'CUSTOM', domainIds: ['d2'] }] };
    await expect(make(w).sut.resolve(input, 'f1')).resolves.toBeTruthy();
  });

  it('requires experiment variants on the domain, or visitors there would never be split', async () => {
    await expect(make({ gap: { pageName: 'Variant B', missing: ['shop.com'] } }).sut.resolve(input, 'f1')).rejects.toMatchObject({
      status: 400, message: expect.stringContaining('"Variant B"'),
    });
  });

  it('checks no steps or variants for a funnel that does not exist yet', async () => {
    const { sut, arms, db } = make();
    await sut.resolve(input, null);
    expect(arms.gapForFunnelUrl).not.toHaveBeenCalled();
    expect(db.page.findMany).not.toHaveBeenCalled();
  });
});

describe('PrismaFunnelUrls.suggest', () => {
  const row = (id: string, type: string, slug: string) => ({ id, type, slug });
  function world(pages: ReturnType<typeof row>[], taken: { pages?: string[]; funnels?: string[]; stored?: string } = {}) {
    const db = {
      pageDomain: { findFirst: vi.fn(async () => null) },
      funnel: {
        findFirst: vi.fn(async ({ where }: any) => (where.urlPath ? null : { urlPath: taken.stored ?? null, steps: pages.map((p) => ({ pageId: p.id })) })),
        findMany: vi.fn(async () => (taken.funnels ?? []).map((urlPath) => ({ urlPath }))),
      },
      page: { findMany: vi.fn(async ({ where }: any) => (where.OR ? (taken.pages ?? []).map((slug) => ({ slug })) : pages)) },
    };
    return new PrismaFunnelUrls(db as never, { gapForFunnelUrl: async () => null }, async () => undefined);
  }

  it('numbers the first page slug past taken paths and follows the page', async () => {
    const pages = [row('ty', 'THANKYOU', 'thanks'), row('lp', 'CUSTOM', '/sale')];
    expect(await world(pages).suggest('f1', 'lp')).toEqual({ domainId: null, path: 'sale-2' });
    expect((await world(pages, { pages: ['/sale-2'], funnels: ['sale-3'] }).suggest('f1', 'lp'))?.path).toBe('sale-4');
  });

  it('does nothing when the added page is not the only one that can open the funnel', async () => {
    const pages = [row('lp', 'LANDING', 'sale'), row('co', 'CHECKOUT', 'pay'), row('ty', 'THANKYOU', 'thanks')];
    expect(await world(pages).suggest('f1', 'co')).toBeNull();
    expect(await world(pages).suggest('f1', 'ty')).toBeNull();
    expect((await world(pages).suggest('f1'))?.path).toBe('sale-2');
  });

  it('keeps a stored path and needs a first page', async () => {
    expect(await world([row('lp', 'LANDING', 'new')], { stored: 'old-2' }).suggest('f1', 'lp')).toBeNull();
    expect(await world([row('ty', 'THANKYOU', 'thanks')]).suggest('f1', 'ty')).toBeNull();
  });

  it('falls back to the funnel id for a slug that cannot be a funnel path', async () => {
    expect((await world([row('lp', 'LANDING', '/')]).suggest('abcdefgh12345678'))?.path).toBe('f-12345678');
    expect((await world([row('lp', 'LANDING', '\u4fc3\u9500')]).suggest('abcdefgh12345678'))?.path).toBe('f-12345678');
    expect((await world([row('lp', 'LANDING', 'x'.repeat(100))]).suggest('f1'))?.path.length).toBeLessThanOrEqual(100);
  });
});
