import { beforeEach, describe, expect, it, vi } from 'vitest';

const { findMany, list } = vi.hoisted(() => ({ findMany: vi.fn(), list: vi.fn() }));

vi.mock('@/composition/order-fulfillment-deps', () => ({
  makeOrderDashboardQuery: () => ({ list }),
  makeOrderEmailMonitor: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ getBasePrisma: () => ({ catalogVariantView: { findMany } }) }));
vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 't1' }));
vi.mock('./checkout-facts', () => ({ loadCheckoutFacts: async () => new Map() }));

import { loadOrdersListData } from './orders-data';

function line(externalRef: string) {
  return { externalRef, title: externalRef, quantity: 1 };
}

describe('order list product images', () => {
  beforeEach(() => {
    list.mockResolvedValue({
      items: [
        {
          id: 'o1', orderNumber: '1', status: 'PAID', capturedTotalMinor: 100, currencyCode: 'USD',
          customerEmail: 'a@b.c', customerName: null, saleRef: 's1', createdAt: new Date(),
          lines: [line('v1'), line('v2'), line('v3')],
        },
      ],
      total: 1, page: 1, limit: 30, totalPages: 1,
    });
  });

  it('shows the variant image, then the product image, then nothing', async () => {
    findMany.mockResolvedValue([
      { externalVariantRef: 'v1', title: '1x', imageUrl: 'https://img/v1.jpg', product: { mediaRefs: ['https://img/p.jpg'] } },
      { externalVariantRef: 'v2', title: '2x', imageUrl: null, product: { mediaRefs: ['https://img/p.jpg'] } },
      { externalVariantRef: 'v3', title: '3x', imageUrl: null, product: { mediaRefs: [] } },
    ]);

    const { rows } = await loadOrdersListData();

    expect(rows[0].products.map((p) => p.imageUrl)).toEqual(['https://img/v1.jpg', 'https://img/p.jpg', null]);
    expect(findMany.mock.calls[0][0].select).toMatchObject({ imageUrl: true });
  });
});
