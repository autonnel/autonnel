import { describe, it, expect } from 'vitest';
import { nextStepHref } from './next-step-href';

describe('nextStepHref', () => {
  it('stays relative when the next page is on the request host', () => {
    expect(nextStepHref({ requestHost: 'a.com', nextSlug: 'checkout', nextHosts: ['b.com', 'a.com'] })).toBe('/checkout');
  });

  it('matches the request host case-insensitively', () => {
    expect(nextStepHref({ requestHost: 'A.com', nextSlug: '/checkout', nextHosts: ['a.com'] })).toBe('/checkout');
  });

  it('goes absolute to the first page host when the next page is elsewhere', () => {
    expect(nextStepHref({ requestHost: 'a.com', nextSlug: 'checkout', nextHosts: ['b.com', 'c.com'] })).toBe('https://b.com/checkout');
  });

  it('returns nothing without a slug or without hosts', () => {
    expect(nextStepHref({ requestHost: 'a.com', nextSlug: null, nextHosts: ['a.com'] })).toBe('');
    expect(nextStepHref({ requestHost: 'a.com', nextSlug: 'checkout', nextHosts: [] })).toBe('');
  });
});
