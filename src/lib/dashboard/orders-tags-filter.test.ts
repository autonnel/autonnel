import { describe, it, expect } from 'vitest';
import { parseOrderListFilters, orderListFilterParams, orderExportHref } from './orders-helpers';

describe('tags filter', () => {
  it('parses a comma list and trims each tag', () => {
    expect(parseOrderListFilters(new URLSearchParams('tags=vip,%20late%20')).tags).toEqual(['vip', 'late']);
  });

  it('omits tags when the param is empty', () => {
    expect(parseOrderListFilters(new URLSearchParams('tags=')).tags).toBeUndefined();
  });

  it('round-trips into the list params and the export link', () => {
    expect(orderListFilterParams({ tags: ['a', 'b'] }).get('tags')).toBe('a,b');
    expect(orderExportHref({ tags: ['a'], status: ['PAID'] })).toContain('tags=a');
  });
});
