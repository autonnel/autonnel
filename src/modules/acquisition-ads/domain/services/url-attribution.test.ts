import { describe, it, expect } from 'vitest';
import { normalizePath, normalizeHost, buildPageIndex, matchPath } from './url-attribution';

describe('normalizePath', () => {
  it('keeps only the lowercased path and drops query and fragment', () => {
    expect(normalizePath('https://Shop.X.com/LP-Glow?utm_source=fb&fbclid=1#top')).toBe('/lp-glow');
  });

  it('strips the trailing slash but keeps the root as /', () => {
    expect(normalizePath('https://a.com/lp/')).toBe('/lp');
    expect(normalizePath('https://a.com/')).toBe('/');
  });

  it('decodes percent-encoding so the slug compares equal', () => {
    expect(normalizePath('https://a.com/lp%2Dglow')).toBe('/lp-glow');
  });

  it('accepts a bare path with no host, because the host is never trusted', () => {
    expect(normalizePath('/lp-glow?x=1')).toBe('/lp-glow');
  });

  it('returns null for unusable input', () => {
    expect(normalizePath(null)).toBeNull();
    expect(normalizePath('')).toBeNull();
    expect(normalizePath('not a url')).toBeNull();
  });

  it('keeps the path when the query string contains an unencoded space', () => {
    expect(normalizePath('https://a.com/lp-glow?utm_term=hello world')).toBe('/lp-glow');
  });

  it('keeps the path when the fragment contains an unencoded space', () => {
    expect(normalizePath('https://a.com/lp-glow#a b')).toBe('/lp-glow');
  });

  it('accepts a protocol-relative url', () => {
    expect(normalizePath('//a.com/lp-glow')).toBe('/lp-glow');
  });
});

describe('matchPath', () => {
  const index = buildPageIndex(
    [
      { id: 'page-lp', slug: 'lp-glow' },
      { id: 'page-shared', slug: 'shared-lp' },
      { id: 'page-orphan', slug: 'orphan' },
    ],
    [
      { id: 'funnel-a', steps: [{ pageId: 'page-lp' }, { pageId: 'page-shared' }] },
      { id: 'funnel-b', steps: [{ pageId: 'page-shared' }] },
    ],
  );

  it('matches a page owned by exactly one funnel', () => {
    const m = matchPath('https://any-domain.example/lp-glow?fbclid=1', index);
    expect(m).toEqual({
      normalizedPath: '/lp-glow',
      pageId: 'page-lp',
      funnelId: 'funnel-a',
      candidateFunnelIds: ['funnel-a'],
      state: 'MATCHED',
    });
  });

  it('takes the funnel named in the link when it uses the page', () => {
    const [named] = matchPath('https://any-domain.example/shared-lp', index).candidateFunnelIds;
    expect(matchPath(`https://any-domain.example/shared-lp?funnelId=${named}`, index)).toMatchObject({ state: 'MATCHED', funnelId: named });
    expect(matchPath('https://any-domain.example/shared-lp?funnelId=other', index).state).toBe('AMBIGUOUS');
  });

  it('reports AMBIGUOUS when the page is referenced by several funnels', () => {
    const m = matchPath('https://any-domain.example/shared-lp', index);
    expect(m.state).toBe('AMBIGUOUS');
    expect(m.funnelId).toBeNull();
    expect(m.candidateFunnelIds).toEqual(['funnel-a', 'funnel-b']);
  });

  it('reports UNMATCHED when the page belongs to no funnel', () => {
    expect(matchPath('https://any-domain.example/orphan', index).state).toBe('UNMATCHED');
  });

  it('reports UNMATCHED when no page has that slug', () => {
    const m = matchPath('https://any-domain.example/nope', index);
    expect(m).toEqual({
      normalizedPath: '/nope',
      pageId: null,
      funnelId: null,
      candidateFunnelIds: [],
      state: 'UNMATCHED',
    });
  });

  it('ignores funnel steps with no pageId instead of throwing', () => {
    const idx = buildPageIndex([{ id: 'p', slug: 's' }], [{ id: 'f', steps: [{}, { pageId: 'p' }] }]);
    expect(matchPath('/s', idx).funnelId).toBe('f');
  });
});

describe('matchPath with per-domain slugs', () => {
  // Two brands each own a "/lp" page on their own domain.
  const index = buildPageIndex(
    [
      { id: 'lp-a', slug: 'lp', hosts: ['a.com'] },
      { id: 'lp-b', slug: 'lp', hosts: ['b.com', 'shop.b.com'] },
      { id: 'solo', slug: 'solo', hosts: ['a.com'] },
    ],
    [
      { id: 'funnel-a', steps: [{ pageId: 'lp-a' }] },
      { id: 'funnel-b', steps: [{ pageId: 'lp-b' }] },
      { id: 'funnel-solo', steps: [{ pageId: 'solo' }] },
    ],
  );

  it('picks the page attached to the destination host', () => {
    expect(matchPath('https://B.com/lp?fbclid=1', index)).toMatchObject({ pageId: 'lp-b', funnelId: 'funnel-b', state: 'MATCHED' });
    expect(matchPath('https://a.com/lp', index)).toMatchObject({ pageId: 'lp-a', funnelId: 'funnel-a' });
  });

  it('does not guess when a shared path arrives on an unknown host or as a bare path', () => {
    expect(matchPath('https://tracker.example/lp', index)).toMatchObject({ pageId: null, state: 'UNMATCHED' });
    expect(matchPath('/lp', index)).toMatchObject({ pageId: null, state: 'UNMATCHED' });
  });

  it('falls back to the path when exactly one page serves it', () => {
    expect(matchPath('https://tracker.example/solo', index)).toMatchObject({ pageId: 'solo', funnelId: 'funnel-solo' });
  });
});

describe('normalizeHost', () => {
  it('returns the lowercased host of an absolute or protocol-relative url', () => {
    expect(normalizeHost('https://Shop.X.com/lp')).toBe('shop.x.com');
    expect(normalizeHost('//a.com/lp')).toBe('a.com');
  });

  it('returns null for a bare path or junk', () => {
    expect(normalizeHost('/lp')).toBeNull();
    expect(normalizeHost('not a url')).toBeNull();
    expect(normalizeHost(null)).toBeNull();
  });
});

describe('funnel URLs', () => {
  const index = buildPageIndex(
    [
      { id: 'lp', slug: 'lp', hosts: ['shop.com'] },
      { id: 'other', slug: 'sale', hosts: ['b.com'] },
    ],
    [
      { id: 'f1', steps: [{ pageId: 'lp' }], url: { domain: 'shop.com', path: 'Sale' } },
      { id: 'f2', steps: [{ pageId: 'lp' }, { pageId: 'other' }] },
    ],
  );

  it('resolves an ad on a funnel URL to that funnel, even when its page is shared', () => {
    expect(matchPath('https://shop.com/sale/?fbclid=1', index)).toMatchObject({ funnelId: 'f1', candidateFunnelIds: ['f1'], state: 'MATCHED' });
  });

  it('only counts on its own domain', () => {
    expect(matchPath('https://b.com/sale', index)).toMatchObject({ pageId: 'other', funnelId: 'f2' });
  });

  it('keeps an exact page address ahead of a funnel URL that differs only in case', () => {
    const clash = buildPageIndex([{ id: 'p', slug: 'sale', hosts: ['shop.com'] }], [
      { id: 'f1', steps: [], url: { domain: 'shop.com', path: 'SALE' } },
      { id: 'f2', steps: [{ pageId: 'p' }] },
    ]);
    expect(matchPath('https://shop.com/sale', clash)).toMatchObject({ pageId: 'p', funnelId: 'f2' });
  });
});
