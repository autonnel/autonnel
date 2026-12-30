import { beforeEach, describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({ approve: vi.fn(), drain: vi.fn() }));

vi.mock('@/composition/make-payments', () => ({ makeConfirmPayPalOrder: () => ({ approve: h.approve }) }));
vi.mock('@/composition/run-checkout-drain', () => ({ runCheckoutDrain: h.drain }));
vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 't1' }));
vi.mock('@/lib/funnel-next-step', () => ({ funnelNextStepIsUpsell: async () => false }));

import { POST } from '../payment/paypal';

async function approve() {
  const res = await POST({
    request: new Request('http://shop.test/api/shop/payment/paypal', { method: 'POST', body: JSON.stringify({ action: 'approved', orderId: 'sale_1' }) }),
    locals: {},
  } as never);
  return res.json();
}

describe('POST /api/shop/payment/paypal capture status', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reports a declined payment as an error and creates no order', async () => {
    h.approve.mockResolvedValue({ status: 'failed', error: 'payment_declined' });
    expect(await approve()).toEqual({ success: false, error: 'payment_declined', orderId: 'sale_1' });
    expect(h.drain).not.toHaveBeenCalled();
  });

  it('lets a buyer under review continue without creating an order', async () => {
    h.approve.mockResolvedValue({ status: 'pending' });
    expect(await approve()).toEqual({ success: true, status: 'processing', orderId: 'sale_1', redirectUrl: '' });
    expect(h.drain).not.toHaveBeenCalled();
  });
});
