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
vi.mock('./find-page-by-host', () => ({
  findPublishedPageByHost: vi.fn(async () => page),
  findPublishedPageById: vi.fn(async () => page),
}));
vi.mock('@/lib/branding/domain-identity', () => ({
  findTenantDomain: vi.fn(async (host?: string | null) => (({ 'a.com': { id: 'dom-a' }, 'b.com': { id: 'dom-b' } }) as Record<string, { id: string }>)[host ?? ''] ?? null),
}));
vi.mock('@/lib/config/keys', () => ({ getGoogleMapsApiKey: async () => '' }));
vi.mock('@/components/builder/migrate-keys', () => ({ migratePuckData: (d: unknown) => d }));

import { getStorefrontPageData } from './load-storefront-page';
import { getPaymentConfig } from './storefront-data.loaders';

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
