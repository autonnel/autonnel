import { describe, it, expect, vi, beforeEach } from 'vitest';

const { create } = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('./make-payments', () => ({ makePaymentsCommand: () => ({ create }), makePaymentsQuery: vi.fn() }));
vi.mock('../lib/branding/domain-identity', () => ({
  findTenantDomain: async (host?: string | null) => (host === 'shop.test' ? { id: 'd1' } : null),
  hostFromUrl: (url?: string | null) => (url ? new URL(url).hostname : null),
}));
vi.mock('@/lib/branding/store-identity', () => ({ resolveBrand: async () => ({ storeName: '' }) }));

import { makePaymentsPort } from './storefront-runtime';
import { Money } from '@/modules/shared-kernel/money';

const request = { origin: 'https://shop.test', host: 'shop.test' };

describe('storefront payments port', () => {
  beforeEach(() => {
    create.mockReset();
  });

  it('passes no provider through so the domain\'s first bound provider is used, and builds the context for it', async () => {
    create.mockImplementation(async (input: any) => {
      const context = await input.contextFor('PAYPAL');
      return { intentId: 'i', provider: 'PAYPAL', providerIntentId: 'order_1', clientHandle: { provider: 'PAYPAL', kind: 'paypal_order', value: 'ignored' }, context };
    });
    const out = await makePaymentsPort(request).create('sale_1', Money.of(100, 'USD'), 'automatic' as any, undefined, undefined);
    const input = create.mock.calls[0]![0];
    expect(input.provider).toBeUndefined();
    expect(input.domainId).toBe('d1');
    expect((await create.mock.results[0]!.value).context.returnUrl).toBe('https://shop.test/api/shop/payment/return/paypal?saleRef=sale_1');
    expect(out.clientHandle).toBe('order_1');
  });

  it('returns the client handle for non-PayPal providers', async () => {
    create.mockResolvedValue({ intentId: 'i', provider: 'STRIPE', providerIntentId: 'pi_1', clientHandle: { provider: 'STRIPE', kind: 'client_secret', value: 'cs_1' } });
    const out = await makePaymentsPort(request).create('sale_1', Money.of(100, 'USD'), 'automatic' as any, 'STRIPE', undefined);
    expect(create.mock.calls[0]![0].provider).toBe('STRIPE');
    expect(out.clientHandle).toBe('cs_1');
  });

  it('resolves the domain from the request host, not the snapshot', async () => {
    create.mockResolvedValue({ intentId: 'i', provider: 'STRIPE', providerIntentId: 'pi_1', clientHandle: { provider: 'STRIPE', kind: 'client_secret', value: 'cs_1' } });
    await makePaymentsPort({ origin: 'https://other.test', host: 'other.test' }).create('sale_1', Money.of(100, 'USD'), 'automatic' as any, 'STRIPE', { host: 'shop.test' } as any);
    expect(create.mock.calls[0]![0].domainId).toBe('');
  });
});
