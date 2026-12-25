import { describe, expect, it } from 'vitest';
import { buildFunnelViewUrl } from './funnels-helpers';

const page = (pageType: string, pageSlug: string, hosts: string[], order = 0) => ({ pageType, order, subOrder: 0, stepSlug: 's', pageSlug, hosts });
const url = { domain: 'shop.com', path: 'sale' };

describe('buildFunnelViewUrl', () => {
  it('is the first page address naming the funnel without a funnel URL', () => {
    expect(buildFunnelViewUrl({ funnelId: 'f', pages: [page('LANDING', 'lp', ['a.com'])], url: null })).toBe('https://a.com/lp?funnelId=f');
  });

  it('is the funnel URL when set, even when the landing page has no domain', () => {
    expect(buildFunnelViewUrl({ funnelId: 'f', pages: [page('LANDING', 'lp', [])], url })).toBe('https://shop.com/sale');
    expect(buildFunnelViewUrl({ funnelId: 'f', pages: [page('CHECKOUT', 'co', ['shop.com'])], url })).toBe('https://shop.com/sale');
  });

  it('is nothing while the funnel has no page the URL could open', () => {
    expect(buildFunnelViewUrl({ funnelId: 'f', pages: [page('THANKYOU', 'ty', ['a.com'])], url })).toBeNull();
  });
});
