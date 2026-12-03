import { describe, it, expect, vi } from 'vitest';

vi.mock('@/composition/make-funnel-dashboard', () => ({ makeFunnelDashboard: vi.fn() }));
vi.mock('@/lib/db', () => ({ getBasePrisma: vi.fn() }));

const { landingLayoutOf } = await import('./make-stats');

const types = new Map([
  ['pre', 'CUSTOM'],
  ['promo', 'CUSTOM'],
  ['co', 'CHECKOUT'],
  ['ty', 'THANKYOU'],
  ['err', 'ERROR'],
]);

describe('landingLayoutOf', () => {
  it('takes the leading landing pages as the landing steps', () => {
    const layout = landingLayoutOf('f', ['pre', 'promo', 'co', 'ty', 'err'], types);
    expect(layout.landingSteps).toBe(2);
    expect(layout.lastPageId).toBe('promo');
    expect(layout.notFirstPageIds).toEqual(['promo', 'co', 'ty', 'err']);
  });

  it('has no last landing step when the funnel has one landing page', () => {
    const layout = landingLayoutOf('f', ['pre', 'co', 'ty'], types);
    expect(layout.landingSteps).toBe(1);
    expect(layout.lastPageId).toBeNull();
    expect(layout.notFirstPageIds).toEqual(['co', 'ty']);
  });

  it('counts every page view as the first step when the funnel starts at checkout', () => {
    const layout = landingLayoutOf('f', ['co', 'ty'], types);
    expect(layout.landingSteps).toBe(0);
    expect(layout.notFirstPageIds).toEqual([]);
    expect(layout.lastPageId).toBeNull();
  });
});
