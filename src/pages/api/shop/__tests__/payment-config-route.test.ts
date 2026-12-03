import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/branding/domain-identity', () => ({
  requestHost: (request: Request) => new URL(request.url).hostname,
  findTenantDomain: async (host?: string | null) => (({ 'a.test': { id: 'd1' }, 'b.test': { id: 'd2' } }) as Record<string, { id: string }>)[host ?? ''] ?? null,
}));
vi.mock('@/lib/payments/resolve-account', () => ({
  resolveDomainAccounts: async (domainId: string) =>
    domainId === 'd1'
      ? [{ accountId: 'a1', provider: 'PAYPAL', config: { clientId: 'client-a1', clientSecret: 'secret' }, bindingSettings: {} }]
      : domainId === 'd2'
        ? [{ accountId: 's2', provider: 'STRIPE', config: { publishableKey: 'pk_2', secretKey: 'sk_2' }, bindingSettings: {} }]
        : [],
}));
vi.mock('@/lib/config/get-config', () => ({
  getConfig: async () => {
    throw new Error('payment.config must not be read');
  },
}));

import { GET } from '../payment-config';

async function get(host: string) {
  const res = await (GET as any)({ request: new Request(`https://${host}/api/shop/payment-config`), params: {}, locals: {} });
  return { status: res.status, body: await res.json() };
}

describe('GET /api/shop/payment-config', () => {
  it('returns the public keys of the host domain\'s accounts', async () => {
    expect(await get('a.test')).toEqual({ status: 200, body: { stripe: null, paypal: { clientId: 'client-a1', enabled: true } } });
    expect(await get('b.test')).toEqual({ status: 200, body: { stripe: { publishableKey: 'pk_2', enabled: true }, paypal: null } });
  });

  it('returns nothing on an unbound or admin host', async () => {
    expect(await get('admin.test')).toEqual({ status: 200, body: { stripe: null, paypal: null } });
  });
});
