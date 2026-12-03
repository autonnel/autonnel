import { describe, it, expect, vi } from 'vitest';
import { PrismaPublicationReader } from './prisma-publication-reader';
import { FunnelSnapshotRef } from '../../domain/value-objects/funnel-snapshot-ref';

interface Page { id: string; type: string; status: string; createdAt: number; slug: string; domains: Array<{ domainId: string; slug: string; createdAt: number }>; publishedData?: unknown }

function fakePrisma(pages: Page[], funnelSteps: Array<Array<{ pageId: string }>> = []) {
  const matchesPage = (p: Page, where: any) =>
    (!where.status || p.status === where.status) && (!where.type?.in || where.type.in.includes(p.type));
  return {
    domain: { findFirst: vi.fn(async ({ where }: any) => (where.host === 'shop.test' ? { id: 'd1' } : null)) },
    funnel: { findMany: vi.fn(async () => funnelSteps.map((steps) => ({ steps }))) },
    page: {
      findFirst: vi.fn(async ({ where }: any) => {
        const some = where.domains?.some;
        const hit = pages.find((p) => matchesPage(p, where) && (!some || p.domains.some((d) => d.domainId === some.domainId && d.slug === some.slug)));
        return hit ? { id: hit.id, publishedData: hit.publishedData ?? null } : null;
      }),
    },
    pageDomain: {
      findFirst: vi.fn(async ({ where }: any) => {
        const rows = pages
          .filter((p) => matchesPage(p, where.page))
          .flatMap((p) => p.domains.filter((d) => where.domainId.in.includes(d.domainId)).map((d) => ({ p, d })))
          .sort((a, b) => a.p.createdAt - b.p.createdAt || a.d.createdAt - b.d.createdAt);
        const first = rows[0];
        return first ? { pageId: first.p.id, slug: first.d.slug, page: { slug: first.p.slug } } : null;
      }),
      findMany: vi.fn(async () => []),
    },
    funnelPublication: { findMany: vi.fn(async () => []) },
  };
}

const checkout: Page = { id: 'co', type: 'CHECKOUT', status: 'PUBLISHED', createdAt: 5, slug: 'checkout-cod-pl', domains: [{ domainId: 'd1', slug: 'checkout-cod-pl', createdAt: 1 }], publishedData: { root: { props: { currency: 'PLN' } } } };
const thanks = (id: string, createdAt: number, status = 'PUBLISHED', domainId = 'd1'): Page => ({ id, type: 'THANKYOU', status, createdAt, slug: `ty-${id}`, domains: [{ domainId, slug: `ty-${id}`, createdAt: 1 }] });

describe('standalone checkout session', () => {
  it('continues a checkout page outside every funnel to the oldest published thank-you page on the domain', async () => {
    const reader = new PrismaPublicationReader(fakePrisma([checkout, thanks('late', 9), thanks('draft', 1, 'DRAFT'), thanks('other', 0, 'PUBLISHED', 'd2'), thanks('early', 3)]) as any);
    const snap = await reader.resolveStandalone('checkout-cod-pl', 'shop.test');
    expect(snap).toEqual({
      funnelId: 'standalone:co',
      version: 1,
      stepSlugs: ['checkout-cod-pl', 'ty-early'],
      entryStep: 'checkout-cod-pl',
      pageHtmlByStep: {},
      pageCurrencyByStep: { 'checkout-cod-pl': 'PLN' },
    });
  });

  it('does not apply to funnel steps, non-checkout pages, domains without a thank-you page or unknown hosts', async () => {
    expect(await new PrismaPublicationReader(fakePrisma([checkout, thanks('t', 1)], [[{ pageId: 'co' }]]) as any).resolveStandalone('checkout-cod-pl', 'shop.test')).toBeNull();
    expect(await new PrismaPublicationReader(fakePrisma([{ ...checkout, type: 'CUSTOM' }, thanks('t', 1)]) as any).resolveStandalone('checkout-cod-pl', 'shop.test')).toBeNull();
    expect(await new PrismaPublicationReader(fakePrisma([checkout]) as any).resolveStandalone('checkout-cod-pl', 'shop.test')).toBeNull();
    expect(await new PrismaPublicationReader(fakePrisma([checkout, thanks('t', 1)]) as any).resolveStandalone('checkout-cod-pl', 'other.test')).toBeNull();
  });
});

describe('FunnelSnapshotRef', () => {
  it('never attributes a standalone checkout to a funnel', () => {
    expect(FunnelSnapshotRef.standalone('co').attributedFunnelId).toBeNull();
    expect(FunnelSnapshotRef.of('fn_1', 2).attributedFunnelId).toBe('fn_1');
  });
});
