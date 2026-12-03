import { describe, it, expect } from 'vitest';
import { parseOrderListFilters, orderListFilterParams } from './orders-helpers';

describe('payment filter', () => {
  it('parses the payment param', () => {
    expect(parseOrderListFilters(new URLSearchParams('payment=COD')).paymentProvider).toBe('COD');
    expect(parseOrderListFilters(new URLSearchParams('payment=')).paymentProvider).toBeUndefined();
  });

  it('round-trips through the filter params', () => {
    const params = orderListFilterParams({ paymentProvider: 'COD' });
    expect(params.get('payment')).toBe('COD');
  });
});
