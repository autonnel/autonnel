import { describe, it, expect } from 'vitest';
import { parseOrderListFilters, parseOrderPageFilters, orderExportHref, orderViewOf, statusTone } from './orders-helpers';

const page = (qs: string) => parseOrderPageFilters(new URLSearchParams(qs));
const PAID = ['PAID', 'SHIPPED', 'DELIVERED'];

describe('orders page status select', () => {
  it('opens on paid, shipped and delivered', () => {
    expect(page('')).toEqual({ status: PAID });
    expect(page('status=paid')).toEqual({ status: PAID });
    expect(page('status=bogus')).toEqual({ status: PAID });
  });

  it('narrows to one choice', () => {
    expect(page('status=shipped')).toEqual({ status: ['SHIPPED'] });
    expect(page('status=delivered')).toEqual({ status: ['DELIVERED'] });
    expect(page('status=refunded')).toEqual({ status: ['REFUNDED', 'PARTIALLY_REFUNDED'] });
  });

  it('lists everything including unpaid under all', () => {
    expect(page('status=all')).toEqual({ unpaid: true });
  });

  it('searches everything from a link without a status, but keeps a chosen one', () => {
    expect(page('q=ann')).toEqual({ search: 'ann', unpaid: true });
    expect(page('q=ann&status=paid')).toEqual({ search: 'ann', status: PAID });
  });

  it('understands older links', () => {
    expect(orderViewOf(new URLSearchParams('status=PENDING'))).toBe('all');
    expect(orderViewOf(new URLSearchParams('status=PARTIALLY_REFUNDED'))).toBe('refunded');
  });

  it('gives the export the same rows as the page', () => {
    for (const qs of ['', 'status=all', 'status=refunded', 'q=ann']) {
      const href = orderExportHref(page(qs));
      expect(parseOrderListFilters(new URL(href, 'http://x').searchParams)).toEqual(page(qs));
    }
  });

  it('leaves the shared parser on orders only by default', () => {
    expect(parseOrderListFilters(new URLSearchParams(''))).toEqual({});
  });

  it('gives unpaid statuses a tone', () => {
    expect(statusTone('UNPAID')).toBe('warn');
    expect(statusTone('CANCELED')).toBe('bad');
  });
});
