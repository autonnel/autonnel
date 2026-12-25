import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  fetchMarketplaceItems,
  fetchMarketplaceTemplatePacks,
  getMarketplaceBrowseUrl,
  getMarketplaceProductUrl,
} from './public-catalog';

const PLUGIN = {
  slug: 'oauth2',
  kind: 'plugin',
  title: 'OAuth2 login',
  tagline: 'Sign in with your IdP',
  category: 'auth',
  tags: [],
  priceCents: 4900,
  currency: 'USD',
  heroImage: null,
  featured: false,
  npmPackage: '@autonnel/plugin-oauth2',
  latestVersion: '1.0.0',
};

const TEMPLATE = {
  slug: 'skincare-pack',
  kind: 'template',
  title: 'Skincare pack',
  tagline: null,
  category: 'beauty',
  tags: [],
  priceCents: 2900,
  currency: 'USD',
  heroImage: 'https://cdn.example.com/hero.png',
  featured: true,
  npmPackage: null,
  latestVersion: null,
};

function mockFetch(impl: (...args: unknown[]) => Promise<unknown>) {
  const fn = vi.fn(impl);
  vi.stubGlobal('fetch', fn);
  return fn;
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchMarketplaceItems', () => {
  it('returns plugins and templates with their kind from the public catalog', async () => {
    const fetchFn = mockFetch(async () => jsonResponse({ items: [PLUGIN, TEMPLATE] }));
    const result = await fetchMarketplaceItems();
    expect(fetchFn).toHaveBeenCalledWith('https://autonnel.com/api/marketplace/items.json', expect.anything());
    expect(result).toEqual({
      ok: true,
      items: [
        {
          slug: 'oauth2',
          kind: 'plugin',
          title: 'OAuth2 login',
          tagline: 'Sign in with your IdP',
          category: 'auth',
          priceCents: 4900,
          currency: 'USD',
          heroImage: null,
          npmPackage: '@autonnel/plugin-oauth2',
        },
        {
          slug: 'skincare-pack',
          kind: 'template',
          title: 'Skincare pack',
          tagline: null,
          category: 'beauty',
          priceCents: 2900,
          currency: 'USD',
          heroImage: 'https://cdn.example.com/hero.png',
          npmPackage: null,
        },
      ],
    });
  });

  it('reports failure on a non-200 response', async () => {
    mockFetch(async () => jsonResponse({ error: 'down' }, 503));
    expect(await fetchMarketplaceItems()).toEqual({ ok: false });
  });

  it('reports failure on a network error', async () => {
    mockFetch(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await fetchMarketplaceItems()).toEqual({ ok: false });
  });

  it('reports failure when the body has no items array', async () => {
    mockFetch(async () => jsonResponse({ nope: true }));
    expect(await fetchMarketplaceItems()).toEqual({ ok: false });
  });

  it('distinguishes an empty catalog from a failure', async () => {
    mockFetch(async () => jsonResponse({ items: [] }));
    expect(await fetchMarketplaceItems()).toEqual({ ok: true, items: [] });
  });

  it('resolves site-relative hero images against the catalog host', async () => {
    mockFetch(async () =>
      jsonResponse({
        items: [
          { ...TEMPLATE, slug: 'a', heroImage: '/marketplace/heroes/bloom.svg' },
          { ...TEMPLATE, slug: 'b', heroImage: 'javascript:alert(1)' },
        ],
      }),
    );
    const result = await fetchMarketplaceItems();
    expect(result.ok && result.items.map((i) => i.heroImage)).toEqual([
      'https://autonnel.com/marketplace/heroes/bloom.svg',
      null,
    ]);
  });

  it('skips malformed items', async () => {
    mockFetch(async () =>
      jsonResponse({
        items: [PLUGIN, { slug: 'x' }, { ...TEMPLATE, kind: 'widget' }, null, 'junk', { ...TEMPLATE, title: 3 }],
      }),
    );
    const result = await fetchMarketplaceItems();
    expect(result.ok && result.items.map((i) => i.slug)).toEqual(['oauth2']);
  });
});

describe('fetchMarketplaceTemplatePacks', () => {
  it('returns only template items', async () => {
    mockFetch(async () => jsonResponse({ items: [PLUGIN, TEMPLATE] }));
    const packs = await fetchMarketplaceTemplatePacks();
    expect(packs.map((p) => p.slug)).toEqual(['skincare-pack']);
  });

  it('returns [] on failure', async () => {
    mockFetch(async () => jsonResponse({}, 500));
    expect(await fetchMarketplaceTemplatePacks()).toEqual([]);
  });
});

describe('marketplace urls', () => {
  it('builds the browse and product urls on autonnel.com by default', () => {
    expect(getMarketplaceBrowseUrl()).toBe('https://autonnel.com/marketplace');
    expect(getMarketplaceProductUrl('oauth2')).toBe('https://autonnel.com/marketplace/oauth2');
  });
});
