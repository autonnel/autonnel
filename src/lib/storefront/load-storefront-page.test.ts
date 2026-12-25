import { beforeEach, describe, expect, it, vi } from 'vitest';

const { ctx } = vi.hoisted(() => ({
  ctx: { nextSlug: 'checkout' as string | null, nextHosts: ['b.com'], funnelId: 'f1', funnelPageType: 'LANDING', stepIndex: 0 },
}));

const page = {
  id: 'lp',
  type: 'LANDING',
  name: 'LP',
  publishedData: { content: [{ type: 'Button', props: { link: { type: 'funnel-cta', url: '' } } }] },
  htmlContent: null,
  settings: {},
  meta: {},
};

vi.mock('./storefront-data.loaders', () => ({
  getTenantInfo: vi.fn(async () => ({ id: 't1', name: 'Shop', faviconUrl: null, logoUrl: null })),
  getFunnelContext: vi.fn(async () => ctx),
  getGlobalScripts: vi.fn(async () => ({ headScripts: [], bodyStartScripts: [], bodyEndScripts: [] })),
  getFunnelScripts: vi.fn(async () => ({ funnelHeadScripts: [], funnelBodyStartScripts: [], funnelBodyEndScripts: [] })),
  getPaymentConfig: vi.fn(async () => ({ paypal: null })),
  extractScriptsFromHtml: () => ({ htmlWithoutScripts: '', scripts: [] }),
  extractProductCurrencyFromPuckData: () => null,
}));
vi.mock('./funnel-url-lookup', () => ({ findFunnelEntryByUrl: vi.fn(async () => null) }));
vi.mock('./find-page-by-host', () => ({
  findPublishedPageByHost: vi.fn(async () => page),
  findPublishedPageById: vi.fn(async () => page),
}));
vi.mock('@/lib/branding/domain-identity', () => ({
  findTenantDomain: vi.fn(async (host?: string | null) => (({ 'a.com': { id: 'dom-a' }, 'b.com': { id: 'dom-b' } }) as Record<string, { id: string }>)[host ?? ''] ?? null),
}));
vi.mock('@/lib/config/keys', () => ({ getGoogleMapsApiKey: async () => '' }));
vi.mock('@/components/builder/migrate-keys', () => ({ migratePuckData: (d: unknown) => d }));

import { getStorefrontPageData, openStorefrontPath } from './load-storefront-page';
import { getFunnelContext, getPaymentConfig } from './storefront-data.loaders';
import { findPublishedPageByHost, findPublishedPageById } from './find-page-by-host';
import { findFunnelEntryByUrl } from './funnel-url-lookup';

beforeEach(() => {
  ctx.nextSlug = 'checkout';
  ctx.nextHosts = ['b.com'];
});

function ctaUrl(data: any): string {
  return data.resolvedPuckData.content[0].props.link.url;
}

describe('loadStorefrontPage funnel CTA', () => {
  it('links relative when the next page lives on the request host', async () => {
    ctx.nextHosts = ['a.com', 'b.com'];
    const data = await getStorefrontPageData('a.com', 'lp', null);
    expect(data!.funnelCtaUrl).toBe('/checkout');
    expect(ctaUrl(data)).toBe('/checkout');
  });

  it('links absolute to the next page host, without any visitor id', async () => {
    const data = await getStorefrontPageData('a.com', 'lp', null);
    expect(data!.funnelCtaUrl).toBe('https://b.com/checkout');
    expect(ctaUrl(data)).toBe('https://b.com/checkout');
  });

  it('has no CTA target when the next page has no domain', async () => {
    ctx.nextHosts = [];
    const data = await getStorefrontPageData('a.com', 'lp', null);
    expect(data!.funnelCtaUrl).toBe('');
  });
});

describe('loadStorefrontPage sibling hosts', () => {
  it('exposes only the next step hosts other than the request host', async () => {
    ctx.nextHosts = ['a.com', 'b.com'];
    const data = await getStorefrontPageData('a.com', 'lp', null);
    expect(data!.siblingHosts).toEqual(['b.com']);
  });

  it('is empty when the page has no next step host', async () => {
    ctx.nextHosts = [];
    const data = await getStorefrontPageData('a.com', 'lp', null);
    expect(data!.siblingHosts).toEqual([]);
  });
});

describe('loadStorefrontPage payment config', () => {
  it('loads the payment methods of the request host\'s domain', async () => {
    vi.mocked(getPaymentConfig).mockClear();
    await getStorefrontPageData('a.com', 'lp', null);
    await getStorefrontPageData('b.com', 'lp', null);
    await getStorefrontPageData('unbound.com', 'lp', null);
    expect(vi.mocked(getPaymentConfig).mock.calls.map((c) => c[1])).toEqual(['dom-a', 'dom-b', null]);
  });
});

describe('funnel URL', () => {
  it('opens the first page of the funnel when no page has the address, ignoring the query funnel', async () => {
    vi.mocked(findPublishedPageByHost).mockResolvedValueOnce(null);
    vi.mocked(findFunnelEntryByUrl).mockResolvedValueOnce({ funnelId: 'f2', pageId: 'lp' });
    vi.mocked(getFunnelContext).mockResolvedValueOnce({ ...ctx, funnelId: 'f2' } as never);
    const data = await getStorefrontPageData('a.com', 'sale', 'f1');
    expect(data).toMatchObject({ page: { id: 'lp' }, urlFunnelId: 'f2' });
    expect(findPublishedPageById).toHaveBeenLastCalledWith('lp');
    expect(getFunnelContext).toHaveBeenLastCalledWith('lp', 'f2');
  });

  it('looks the funnel up again when the cached page is no longer one of its steps', async () => {
    vi.mocked(findPublishedPageByHost).mockResolvedValueOnce(null);
    vi.mocked(findFunnelEntryByUrl).mockResolvedValueOnce({ funnelId: 'f2', pageId: 'old' }).mockResolvedValueOnce({ funnelId: 'f2', pageId: 'new' });
    vi.mocked(getFunnelContext).mockResolvedValueOnce({ ...ctx, funnelId: null } as never).mockResolvedValueOnce({ ...ctx, funnelId: 'f2' } as never);
    const data = await getStorefrontPageData('a.com', 'sale', null);
    expect(findFunnelEntryByUrl).toHaveBeenLastCalledWith('a.com', 'sale', { fresh: true });
    expect(findPublishedPageById).toHaveBeenLastCalledWith('new');
    expect(data).toMatchObject({ funnelId: 'f2', urlFunnelId: 'f2' });
  });

  it('redirects to the checkout that replaced a deleted landing page', async () => {
    vi.mocked(findPublishedPageByHost).mockResolvedValueOnce(null);
    vi.mocked(findPublishedPageById).mockResolvedValueOnce(null);
    vi.mocked(findFunnelEntryByUrl)
      .mockResolvedValueOnce({ funnelId: 'f2', pageId: 'gone' })
      .mockResolvedValueOnce({ funnelId: 'f2', pageId: 'co', redirectTo: 'https://b.com/co' });
    const url = new URL('https://a.com/sale?fbclid=x&funnelId=f1&utm_source=fb');
    expect(await openStorefrontPath('a.com', 'sale', url.searchParams)).toEqual({
      kind: 'redirect',
      url: 'https://b.com/co?fbclid=x&funnelId=f2&utm_source=fb',
    });
  });

  it('is not consulted when a page has the address', async () => {
    vi.mocked(findFunnelEntryByUrl).mockClear();
    const data = await getStorefrontPageData('a.com', 'lp', null);
    expect(findFunnelEntryByUrl).not.toHaveBeenCalled();
    expect(data!.urlFunnelId).toBeUndefined();
  });

  it('is not found when the first page is not published', async () => {
    vi.mocked(findPublishedPageByHost).mockResolvedValueOnce(null);
    vi.mocked(findPublishedPageById).mockResolvedValueOnce(null);
    vi.mocked(findFunnelEntryByUrl).mockResolvedValueOnce({ funnelId: 'f2', pageId: 'lp' });
    expect(await getStorefrontPageData('a.com', 'sale', null)).toBeNull();
  });
});
