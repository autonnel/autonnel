import { describe, expect, it } from 'vitest';
import { formatShippingAddress } from './orders-helpers';

describe('formatShippingAddress', () => {
  it('formats a full address into display lines', () => {
    expect(
      formatShippingAddress({
        line1: 'Koźlątkòw',
        line2: '24',
        city: 'Kozlatkow',
        postalCode: '62 850',
        countryCode: 'PL',
      }),
    ).toEqual(['Koźlątkòw', '24', '62 850 Kozlatkow', 'Poland (PL)']);
  });

  it('includes the region and skips blank parts', () => {
    expect(
      formatShippingAddress({ line1: '1 Main St', line2: ' ', city: 'Austin', region: 'TX', postalCode: '78701', countryCode: 'us' }),
    ).toEqual(['1 Main St', '78701 Austin, TX', 'United States (US)']);
  });

  it('returns no lines when the address is missing or malformed', () => {
    expect(formatShippingAddress(null)).toEqual([]);
    expect(formatShippingAddress(undefined)).toEqual([]);
    expect(formatShippingAddress({ line1: 42 } as Record<string, unknown>)).toEqual([]);
  });

  it('keeps an unknown country code as is', () => {
    expect(formatShippingAddress({ line1: 'x', countryCode: 'XK1' })).toEqual(['x', 'XK1']);
  });
});
