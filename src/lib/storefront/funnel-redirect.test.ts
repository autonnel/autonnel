import { describe, it, expect } from 'vitest';
import { buildFunnelRedirect } from './funnel-redirect';

const target = { funnelId: 'f1', nextPageId: 'p2', nextSlug: 'checkout', nextHosts: ['b.com'] };

describe('buildFunnelRedirect', () => {
  it('keeps same-host targets relative and strips identity params', () => {
    const r = buildFunnelRedirect({
      target: { ...target, nextHosts: ['a.com'] },
      requestHost: 'a.com',
      search: '?anid=v1&goid=g&fbclid=x',
      cookieAnid: 'v1',
    });
    expect(r).toEqual({ status: 302, location: '/checkout?fbclid=x&funnelId=f1' });
  });

  it('goes absolute to a sibling host and carries the anid cookie', () => {
    const r = buildFunnelRedirect({ target, requestHost: 'a.com', search: '?fbclid=x', cookieAnid: 'v1' });
    expect(r).toEqual({ status: 302, location: 'https://b.com/checkout?fbclid=x&funnelId=f1&anid=v1' });
  });

  it('omits anid cross-host when the visitor has none', () => {
    const r = buildFunnelRedirect({ target, requestHost: 'a.com', search: '', cookieAnid: null });
    expect(r).toEqual({ status: 302, location: 'https://b.com/checkout?funnelId=f1' });
  });

  it('keeps the id from the URL on a same-host hop when the request has no cookie', () => {
    const r = buildFunnelRedirect({
      target: { ...target, nextHosts: ['a.com'] },
      requestHost: 'a.com',
      search: '?anid=v1&fbclid=x',
      cookieAnid: null,
    });
    expect(r).toEqual({ status: 302, location: '/checkout?fbclid=x&funnelId=f1&anid=v1' });
  });

  it('carries the id from the URL to a sibling host when the request has no cookie', () => {
    const r = buildFunnelRedirect({ target, requestHost: 'a.com', search: '?anid=v1', cookieAnid: null });
    expect(r).toEqual({ status: 302, location: 'https://b.com/checkout?funnelId=f1&anid=v1' });
  });

  it('404s when the next page has no domain', () => {
    const r = buildFunnelRedirect({ target: { ...target, nextHosts: [] }, requestHost: 'a.com', search: '', cookieAnid: 'v1' });
    expect(r).toEqual({ status: 404, message: 'Next page has no domain' });
  });
});
