import { describe, expect, it } from 'vitest';
import { funnelUrlHref, funnelUrlOf } from './funnel-url';
import { FunnelUrlError, normalizeFunnelUrlPath } from './funnel-url-path';

const rejects = (raw: string) => expect(() => normalizeFunnelUrlPath(raw), raw).toThrow(FunnelUrlError);

describe('normalizeFunnelUrlPath', () => {
  it('stores the path like a page slug', () => {
    expect(normalizeFunnelUrlPath(' /summer-sale/ ')).toBe('summer-sale');
    expect(normalizeFunnelUrlPath('eu/Summer_Sale')).toBe('eu/Summer_Sale');
  });

  it('refuses an empty path and the domain root', () => {
    for (const raw of ['', '  ', '/', '//']) rejects(raw);
  });

  it('refuses characters and segments a page address cannot have', () => {
    for (const raw of ['a b', 'a?x=1', 'a#x', 'a//b', 'a/../b', 'https://x.com/a', 'a%20b']) rejects(raw);
  });

  it('refuses paths that are served as files', () => {
    for (const raw of ['sitemap.xml', 'a/b.html', '.well-known/x']) rejects(raw);
  });

  it('refuses system routes', () => {
    for (const raw of ['api/x', 'n/abc/def', 'storefront/x', '_astro/x', 'favicon', 'sitemap', 'api', 'n']) rejects(raw);
  });

  it('refuses a path longer than a page slug may be', () => {
    rejects('a'.repeat(1000));
  });
});

describe('funnelUrlOf', () => {
  it('counts as set only when both parts are present', () => {
    const urlDomain = { id: 'd1', host: 'shop.com' };
    expect(funnelUrlOf({ urlDomain, urlPath: 'sale' })).toEqual({ domainId: 'd1', domain: 'shop.com', path: 'sale' });
    expect(funnelUrlOf({ urlDomain: null, urlPath: 'sale' })).toBeNull();
    expect(funnelUrlOf({ urlDomain, urlPath: null })).toBeNull();
  });
});

describe('funnelUrlHref', () => {
  it('builds the public address', () => {
    expect(funnelUrlHref({ domain: 'shop.com', path: 'sale' })).toBe('https://shop.com/sale');
    expect(funnelUrlHref({ domain: 'localhost:4321', path: 'sale' })).toBe('http://localhost:4321/sale');
  });
});
