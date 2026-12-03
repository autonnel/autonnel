import { describe, it, expect, vi } from 'vitest';
import { handleCreateIntent as handle } from '../intent';
import { CreatePaymentIntentService } from '../../../../modules/payments/application/create-payment-intent.service';

const domains: Record<string, { id: string }> = { 'shop.test': { id: 'd_bound' }, 'unbound.test': { id: 'd_unbound' } };
const findDomain = async (host: string) => domains[host] ?? null;
const handleCreateIntent = (req: Request, service: any, resolveAmount: any) => handle(req, service, resolveAmount, findDomain);

const authoritative = async () => ({ amountMinor: 1999, currencyCode: 'USD' });
const withCookie = (body: object, host = 'shop.test') =>
  new Request(`https://${host}/api/payment/intent`, {
    method: 'POST',
    headers: { cookie: 'an_checkout_session=signed' },
    body: JSON.stringify(body),
  });

describe('POST /api/payment/intent', () => {
  it('charges the server-recomputed amount, ignoring any client amount', async () => {
    const service = { create: vi.fn(async (_cmd: any) => ({ intentId: 'int_1', clientHandle: { provider: 'STRIPE', kind: 'client_secret', value: 'cs_1' } })) };
    const res = await handleCreateIntent(withCookie({ saleRef: 'sale_1', captureMethod: 'automatic' }), service as any, authoritative);
    expect(res.status).toBe(200);
    expect((await res.json() as any).clientHandle.value).toBe('cs_1');
    expect(service.create).toHaveBeenCalledOnce();
    expect(service.create.mock.calls[0]![0].amount.amountMinor).toBe(1999);
  });

  it('rejects a tampered (lower) client amount as a mismatch', async () => {
    const service = { create: vi.fn() };
    const res = await handleCreateIntent(withCookie({ saleRef: 'sale_1', amountMinor: 1, currencyCode: 'USD' }), service as any, authoritative);
    expect(res.status).toBe(409);
    expect((await res.json() as any).error).toBe('amount_mismatch');
    expect(service.create).not.toHaveBeenCalled();
  });

  it('accepts a matching client amount and charges the authoritative total', async () => {
    const service = { create: vi.fn(async (_cmd: any) => ({ intentId: 'int_1', clientHandle: { provider: 'STRIPE', kind: 'client_secret', value: 'cs_1' } })) };
    const res = await handleCreateIntent(withCookie({ saleRef: 'sale_1', amountMinor: 1999, currencyCode: 'USD' }), service as any, authoritative);
    expect(res.status).toBe(200);
    expect(service.create.mock.calls[0]![0].amount.amountMinor).toBe(1999);
  });

  it('rejects when no valid session cookie resolves an authoritative amount', async () => {
    const service = { create: vi.fn() };
    const req = new Request('https://x/api/payment/intent', { method: 'POST', body: JSON.stringify({ saleRef: 'sale_1', amountMinor: 1999, currencyCode: 'USD' }) });
    const res = await handleCreateIntent(req, service as any, async () => null);
    expect(res.status).toBe(401);
    expect(service.create).not.toHaveBeenCalled();
  });

  it('returns 400 when saleRef is missing', async () => {
    const service = { create: vi.fn() };
    const res = await handleCreateIntent(withCookie({ amountMinor: 1999, currencyCode: 'USD' }), service as any, authoritative);
    expect(res.status).toBe(400);
    expect(service.create).not.toHaveBeenCalled();
  });

  it('returns 422 when the cart prices to a non-positive total', async () => {
    const service = { create: vi.fn() };
    const res = await handleCreateIntent(withCookie({ saleRef: 'sale_1' }), service as any, async () => ({ amountMinor: 0, currencyCode: 'USD' }));
    expect(res.status).toBe(422);
    expect(service.create).not.toHaveBeenCalled();
  });

  it('passes the request host\'s domain to the service', async () => {
    const service = { create: vi.fn(async (_cmd: any) => ({ intentId: 'int_1', clientHandle: { provider: 'STRIPE', kind: 'client_secret', value: 'cs_1' } })) };
    await handleCreateIntent(withCookie({ saleRef: 'sale_1' }), service as any, authoritative);
    expect(service.create.mock.calls[0]![0].domainId).toBe('d_bound');
  });

  function realService() {
    const forDomain = vi.fn(async (domainId: string) => (domainId === 'd_bound' ? [{ accountId: 'acc', provider: 'STRIPE', config: {}, bindingSettings: {} }] : []));
    const providerForAccount = vi.fn();
    const service = new CreatePaymentIntentService({
      providerForAccount,
      intentRepo: { findBySaleRef: async () => null } as any,
      accounts: { forDomain, forIntent: vi.fn() } as any,
      events: { publish: vi.fn() } as any,
      newIntentId: () => 'int_x',
    });
    return { service, forDomain, providerForAccount };
  }

  it('returns 409 when the host\'s domain has no bound payment account', async () => {
    const { service, forDomain, providerForAccount } = realService();
    const res = await handleCreateIntent(withCookie({ saleRef: 'sale_1' }, 'unbound.test'), service, authoritative);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'no payment account bound to this domain' });
    expect(forDomain).toHaveBeenCalledWith('d_unbound');
    expect(providerForAccount).not.toHaveBeenCalled();
  });

  it('returns 409 on the admin host (no tenant domain)', async () => {
    const { service, forDomain, providerForAccount } = realService();
    const res = await handleCreateIntent(withCookie({ saleRef: 'sale_1' }, 'admin.test'), service, authoritative);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'no payment account bound to this domain' });
    expect(forDomain).not.toHaveBeenCalled();
    expect(providerForAccount).not.toHaveBeenCalled();
  });
});
