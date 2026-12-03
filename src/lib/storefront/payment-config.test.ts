import { describe, it, expect, vi } from 'vitest';

const accountsByDomain: Record<string, Array<{ accountId: string; provider: string; config: Record<string, unknown>; bindingSettings: Record<string, string> }>> = {
  d1: [{ accountId: 'a1', provider: 'PAYPAL', config: { clientId: 'client-a1', clientSecret: 'secret-a1', mode: 'live' }, bindingSettings: {} }],
  d2: [
    { accountId: 'a2', provider: 'PAYPAL', config: { clientId: 'client-a2', clientSecret: 'secret-a2' }, bindingSettings: {} },
    { accountId: 's2', provider: 'STRIPE', config: { publishableKey: 'pk_s2', secretKey: 'sk_s2' }, bindingSettings: {} },
  ],
};

const resolveDomainAccounts = vi.fn(async (domainId: string) => accountsByDomain[domainId] ?? []);
vi.mock('@/lib/payments/resolve-account', () => ({ resolveDomainAccounts }));
vi.mock('@/lib/config/payment', () => ({
  getPaymentConfigDoc: async () => {
    throw new Error('payment.config must not be read');
  },
}));

import { getPaymentConfig } from './storefront-data.loaders';

describe('getPaymentConfig per domain', () => {
  it('embeds the public config of the accounts bound to the given domain', async () => {
    const one = await getPaymentConfig('CHECKOUT', 'd1');
    const two = await getPaymentConfig('CHECKOUT', 'd2');
    expect(one.paypal?.clientId).toBe('client-a1');
    expect(one.paypal?.mode).toBe('live');
    expect(one.providers?.card).toBeUndefined();
    expect(two.paypal?.clientId).toBe('client-a2');
    expect(two.providers?.card).toEqual({ publishableKey: 'pk_s2', currency: 'USD' });
  });

  it('never exposes account secrets', async () => {
    const serialized = JSON.stringify(await getPaymentConfig('CHECKOUT', 'd2'));
    expect(serialized).not.toContain('secret-a2');
    expect(serialized).not.toContain('sk_s2');
  });

  it('has no methods without a domain or with nothing bound', async () => {
    resolveDomainAccounts.mockClear();
    expect(await getPaymentConfig('CHECKOUT', null)).toEqual({ paypal: null, providers: {} });
    expect(resolveDomainAccounts).not.toHaveBeenCalled();
    expect(await getPaymentConfig('CHECKOUT', 'unbound')).toEqual({ paypal: null, providers: {} });
  });

  it('skips non-payment pages', async () => {
    resolveDomainAccounts.mockClear();
    expect(await getPaymentConfig('LANDING', 'd1')).toEqual({ paypal: null, providers: {} });
    expect(resolveDomainAccounts).not.toHaveBeenCalled();
  });
});
