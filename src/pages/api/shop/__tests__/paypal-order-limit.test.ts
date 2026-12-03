import { describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({ approve: vi.fn() }));

vi.mock('@/composition/make-payments', () => ({ makeConfirmPayPalOrder: () => ({ approve: h.approve }) }));
vi.mock('@/composition/run-checkout-drain', () => ({ runCheckoutDrain: vi.fn() }));
vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 't1' }));
vi.mock('@/lib/funnel-next-step', () => ({ funnelNextStepIsUpsell: async () => false }));

import { POST } from '../payment/paypal';

describe('POST /api/shop/payment/paypal order limit', () => {
  it('passes a guard denial through with message and previous order url', async () => {
    h.approve.mockResolvedValue({ status: 'failed', error: 'ORDER_LIMIT_REACHED', message: 'Limit reached', previousOrderUrl: 'https://x/o/1' });
    const res = await POST({
      request: new Request('http://shop.test/api/shop/payment/paypal', { method: 'POST', body: JSON.stringify({ action: 'approve', orderId: 'sale_1' }) }),
      locals: {},
    } as never);
    expect(await res.json()).toEqual({ success: false, error: 'ORDER_LIMIT_REACHED', orderId: 'sale_1', message: 'Limit reached', previousOrderUrl: 'https://x/o/1' });
  });
});
