import { describe, expect, it } from 'vitest';
import { buildPreviewUrl, buildStorefrontUrls } from './preview-url';

describe('buildPreviewUrl', () => {
  it('carries the page id so preview resolves the exact page', () => {
    expect(buildPreviewUrl('offer', 'p1')).toBe('/preview/offer?pageId=p1');
    expect(buildPreviewUrl('/offer', 'p1')).toBe('/preview/offer?pageId=p1');
  });

  it('maps the root slug to the bare preview path', () => {
    expect(buildPreviewUrl('/', 'p 2')).toBe('/preview/?pageId=p%202');
  });
});

describe('buildStorefrontUrls', () => {
  it('builds one url per host in order', () => {
    expect(buildStorefrontUrls('offer', ['b.com', 'a.com'])).toEqual(['https://b.com/offer', 'https://a.com/offer']);
    expect(buildStorefrontUrls('/', ['a.com'])).toEqual(['https://a.com/']);
    expect(buildStorefrontUrls('/x', ['shop.localhost'])).toEqual(['http://shop.localhost/x']);
  });

  it('returns nothing when the page has no host', () => {
    expect(buildStorefrontUrls('offer', [])).toEqual([]);
  });
});
