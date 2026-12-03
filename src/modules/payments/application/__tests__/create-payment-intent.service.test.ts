import { describe, it, expect, vi } from 'vitest';
import { CreatePaymentIntentService, NoPaymentAccountError, CheckoutBlockedError } from '../create-payment-intent.service';
import { Money } from '../../../shared-kernel/money';
import { SaleRef, CaptureMethod } from '../../domain/value-objects';

function account(provider: string, bindingSettings: Record<string, string> = {}) {
  return { accountId: `acc_${provider.toLowerCase()}`, provider, config: { ...bindingSettings }, bindingSettings };
}

function makeDeps() {
  const saved: any[] = [];
  const provider = {
    slug: 'STRIPE' as const,
    createIntent: vi.fn(async () => ({ providerRef: { provider: 'STRIPE' as const, providerIntentId: 'pi_1' }, clientHandle: { provider: 'STRIPE' as const, kind: 'client_secret' as const, value: 'cs_1' } })),
    authorize: vi.fn(), capture: vi.fn(), cancel: vi.fn(), getIntent: vi.fn(), refund: vi.fn(), verifyWebhookSignature: vi.fn(), parseWebhook: vi.fn(),
  };
  const repo = { save: vi.fn(async (i: any) => { saved.push(i); }), findById: vi.fn(), findByProviderRef: vi.fn(), findBySaleRef: vi.fn(async () => null), findStaleProcessing: vi.fn() };
  const accounts = { forDomain: vi.fn(async (_domainId: string) => [account('STRIPE')]), forIntent: vi.fn() };
  const events = { publish: vi.fn() };
  const idGen = () => 'int_1';
  return { provider, repo, accounts, events, saved, idGen };
}

describe('CreatePaymentIntentService', () => {
  it('creates a provider intent and returns a ClientHandle without ever writing paid state', async () => {
    const d = makeDeps();
    const svc = new CreatePaymentIntentService({
      providerForAccount: async () => d.provider as any,
      intentRepo: d.repo as any,
      accounts: d.accounts as any,
      events: d.events as any,
      newIntentId: d.idGen,
    });
    const out = await svc.create({ domainId: 'd1', saleRef: SaleRef.of('sale_1'), amount: Money.of(1999, 'USD'), captureMethod: CaptureMethod.AUTOMATIC });
    expect(out.clientHandle.value).toBe('cs_1');
    expect(d.provider.createIntent).toHaveBeenCalledOnce();
    expect(d.saved[0].status).toBe('REQUIRES_PAYMENT');
  });

  it('reuses the existing in-flight intent for the same SaleRef (idempotent)', async () => {
    const d = makeDeps();
    d.repo.findBySaleRef = vi.fn(async () => ({ id: 'int_existing', status: 'REQUIRES_PAYMENT', providerRef: { provider: 'STRIPE', providerIntentId: 'pi_existing' } })) as any;
    const svc = new CreatePaymentIntentService({
      providerForAccount: async () => d.provider as any,
      intentRepo: d.repo as any,
      accounts: d.accounts as any,
      events: d.events as any,
      newIntentId: d.idGen,
    });
    const out = await svc.create({ domainId: 'd1', saleRef: SaleRef.of('sale_1'), amount: Money.of(1999, 'USD'), captureMethod: CaptureMethod.AUTOMATIC });
    expect(out.intentId).toBe('int_existing');
    expect(d.provider.createIntent).not.toHaveBeenCalled();
  });

  it('defaults to the first bound provider, builds the context for it and returns the selected slug', async () => {
    const d = makeDeps();
    d.accounts.forDomain = vi.fn(async () => [account('PAYPAL')]) as never;
    const contextFor = vi.fn(async (slug: string) => ({ buyer: {}, lines: [], returnUrl: `https://shop/return/${slug.toLowerCase()}` }));
    const svc = new CreatePaymentIntentService({ providerForAccount: async () => d.provider as any, intentRepo: d.repo as any, accounts: d.accounts as any, events: d.events as any, newIntentId: d.idGen });
    const out = await svc.create({ domainId: 'd1', saleRef: SaleRef.of('sale_1'), amount: Money.of(100, 'USD'), captureMethod: CaptureMethod.AUTOMATIC, contextFor });
    expect(out.provider).toBe('PAYPAL');
    expect(contextFor).toHaveBeenCalledWith('PAYPAL');
    expect((d.provider.createIntent as any).mock.calls[0][0].context.returnUrl).toBe('https://shop/return/paypal');
  });

  it('returns the existing intent\'s provider when reusing it', async () => {
    const d = makeDeps();
    d.repo.findBySaleRef = vi.fn(async () => ({ id: 'int_existing', provider: 'PAYPAL', status: 'REQUIRES_PAYMENT', providerRef: { provider: 'PAYPAL', providerIntentId: 'order_1' } })) as any;
    const svc = new CreatePaymentIntentService({ providerForAccount: async () => d.provider as any, intentRepo: d.repo as any, accounts: d.accounts as any, events: d.events as any, newIntentId: d.idGen });
    const out = await svc.create({ domainId: 'd1', saleRef: SaleRef.of('sale_1'), amount: Money.of(100, 'USD'), captureMethod: CaptureMethod.AUTOMATIC });
    expect(out.provider).toBe('PAYPAL');
    expect(out.providerIntentId).toBe('order_1');
  });

  it('rejects a non-positive amount', async () => {
    const d = makeDeps();
    const svc = new CreatePaymentIntentService({ providerForAccount: async () => d.provider as any, intentRepo: d.repo as any, accounts: d.accounts as any, events: d.events as any, newIntentId: d.idGen });
    await expect(svc.create({ domainId: 'd1', saleRef: SaleRef.of('s'), amount: Money.of(0, 'USD'), captureMethod: CaptureMethod.AUTOMATIC })).rejects.toThrow();
  });

  it('marks redirect intents PROCESSING and forwards the request context', async () => {
    const d = makeDeps();
    d.provider.createIntent = vi.fn(async () => ({ providerRef: { provider: 'ACME', providerIntentId: 'sale_1' }, clientHandle: { provider: 'ACME', kind: 'redirect_url' as const, value: 'https://pay/x' } })) as never;
    d.accounts.forDomain = vi.fn(async () => [account('ACME')]) as never;
    const svc = new CreatePaymentIntentService({ providerForAccount: async () => d.provider as any, intentRepo: d.repo as any, accounts: d.accounts as any, events: d.events as any, newIntentId: d.idGen });
    const context = { buyer: { email: 'a@b.c' }, lines: [] };
    const out = await svc.create({ domainId: 'd1', saleRef: SaleRef.of('sale_1'), amount: Money.of(100, 'USD'), captureMethod: CaptureMethod.AUTOMATIC, provider: 'ACME', context });
    expect(out.clientHandle.kind).toBe('redirect_url');
    expect(d.saved[0].status).toBe('PROCESSING');
    expect((d.provider.createIntent as any).mock.calls[0][0].context).toBe(context);
  });
  it('logs the currency code and rethrows when the provider rejects intent creation', async () => {
    const d = makeDeps();
    d.provider.createIntent = vi.fn(async () => { throw new Error('Currency JPY is not supported'); }) as never;
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const svc = new CreatePaymentIntentService({ providerForAccount: async () => d.provider as any, intentRepo: d.repo as any, accounts: d.accounts as any, events: d.events as any, newIntentId: d.idGen });
    await expect(svc.create({ domainId: 'd1', saleRef: SaleRef.of('sale_9'), amount: Money.of(1000, 'JPY'), captureMethod: CaptureMethod.AUTOMATIC })).rejects.toThrow('Currency JPY is not supported');
    const logged = spy.mock.calls.map((c) => String(c[0])).find((line) => line.includes('Payment intent creation failed'));
    spy.mockRestore();
    expect(logged).toBeDefined();
    expect(JSON.parse(logged!).currencyCode).toBe('JPY');
    expect(d.saved).toHaveLength(0);
  });

  it('logs buyer-facing provider errors at warn and still rethrows', async () => {
    const d = makeDeps();
    d.provider.createIntent = vi.fn(async () => { throw Object.assign(new Error('COD_ADDRESS_NOT_FOUND'), { buyerFacing: true }); }) as never;
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const svc = new CreatePaymentIntentService({ providerForAccount: async () => d.provider as any, intentRepo: d.repo as any, accounts: d.accounts as any, events: d.events as any, newIntentId: d.idGen });
    await expect(svc.create({ domainId: 'd1', saleRef: SaleRef.of('sale_9'), amount: Money.of(1000, 'USD'), captureMethod: CaptureMethod.AUTOMATIC })).rejects.toThrow('COD_ADDRESS_NOT_FOUND');
    const lines = spy.mock.calls.map((c) => String(c[0]));
    spy.mockRestore();
    expect(lines.some((l) => l.includes('Payment intent rejected'))).toBe(true);
    expect(lines.some((l) => l.includes('Payment intent creation failed'))).toBe(false);
  });

  describe('domain accounts', () => {
    function service(d: ReturnType<typeof makeDeps>) {
      return new CreatePaymentIntentService({ providerForAccount: vi.fn(async () => d.provider as any), intentRepo: d.repo as any, accounts: d.accounts as any, events: d.events as any, newIntentId: d.idGen });
    }
    const input = { domainId: 'd1', saleRef: SaleRef.of('sale_1'), amount: Money.of(1000, 'USD'), captureMethod: CaptureMethod.AUTOMATIC, provider: 'PAYPAL' };

    it('rejects when the domain has no bound account', async () => {
      const d = makeDeps();
      d.accounts.forDomain = vi.fn(async () => []) as never;
      const run = service(d).create(input);
      await expect(run).rejects.toBeInstanceOf(NoPaymentAccountError);
      await expect(run).rejects.toThrow('no payment account bound to this domain');
      expect(d.accounts.forDomain).toHaveBeenCalledWith('d1');
      expect(d.provider.createIntent).not.toHaveBeenCalled();
    });

    it('rejects a checkout host without a domain', async () => {
      const d = makeDeps();
      await expect(service(d).create({ ...input, domainId: '' })).rejects.toBeInstanceOf(NoPaymentAccountError);
      expect(d.accounts.forDomain).not.toHaveBeenCalled();
    });

    it('rejects a provider that is not bound to the domain', async () => {
      const d = makeDeps();
      d.accounts.forDomain = vi.fn(async () => [account('PHOTONPAY', { siteId: 'S1' })]) as never;
      await expect(service(d).create(input)).rejects.toBeInstanceOf(NoPaymentAccountError);
      expect(d.saved).toHaveLength(0);
    });

    it('builds the provider from the bound account and snapshots it on the intent', async () => {
      const d = makeDeps();
      const paypal = account('PAYPAL', { merchantId: 'm1' });
      d.accounts.forDomain = vi.fn(async () => [account('PHOTONPAY'), paypal]) as never;
      const svc = service(d);
      await svc.create(input);
      expect((svc as any).deps.providerForAccount).toHaveBeenCalledWith(paypal);
      expect(d.saved[0].provider).toBe('PAYPAL');
      expect(d.saved[0].accountId).toBe('acc_paypal');
      expect(d.saved[0].bindingSettings).toEqual({ merchantId: 'm1' });
    });
  });

  describe('checkout guard', () => {
    const snapshot = { buyer: { channel: 'email', normalized: ' Buyer@Example.com ' }, visitorId: 'v1', host: 'shop.test', funnelId: 'f1' };
    const build = (d: ReturnType<typeof makeDeps>, checkoutGuard?: any) => new CreatePaymentIntentService({ providerForAccount: async () => d.provider as any, intentRepo: d.repo as any, accounts: d.accounts as any, events: d.events as any, newIntentId: d.idGen, checkoutGuard });
    const run = (svc: CreatePaymentIntentService, extra: Record<string, unknown> = {}) => svc.create({ domainId: 'd1', saleRef: SaleRef.of('sale_1'), amount: Money.of(1999, 'USD'), captureMethod: CaptureMethod.AUTOMATIC, checkoutSnapshot: snapshot, ...extra });

    it('denies before any provider call or save', async () => {
      const d = makeDeps();
      const guard = vi.fn(async () => ({ code: 'ORDER_LIMIT', message: 'Too many', previousOrderUrl: 'https://x/o' }));
      const err = await run(build(d, guard)).catch((e) => e);
      expect(err).toBeInstanceOf(CheckoutBlockedError);
      expect(err).toMatchObject({ name: 'CheckoutBlockedError', message: 'ORDER_LIMIT', code: 'ORDER_LIMIT', buyerMessage: 'Too many', previousOrderUrl: 'https://x/o' });
      expect(d.provider.createIntent).not.toHaveBeenCalled();
      expect(d.repo.save).not.toHaveBeenCalled();
    });

    it('passes the resolved slug, amount and snapshot fields to the guard', async () => {
      const d = makeDeps();
      const guard = vi.fn(async () => null);
      await run(build(d, guard));
      expect(guard).toHaveBeenCalledWith({ email: 'buyer@example.com', visitorId: 'v1', provider: 'STRIPE', host: 'shop.test', funnelId: 'f1', amountMinor: 1999, currencyCode: 'USD', stage: 'submit', excludeSaleRef: 'sale_1' });
      expect(d.provider.createIntent).toHaveBeenCalledOnce();
    });

    it('passes nulls without a snapshot or for non-email buyers', async () => {
      const d = makeDeps();
      const guard = vi.fn(async () => null);
      await run(build(d, guard), { checkoutSnapshot: undefined });
      await run(build(d, guard), { checkoutSnapshot: { buyer: { channel: 'phone', normalized: '+1' } } });
      expect(guard).toHaveBeenNthCalledWith(1, expect.objectContaining({ email: null, visitorId: null, host: null, funnelId: null }));
      expect(guard).toHaveBeenNthCalledWith(2, expect.objectContaining({ email: null }));
    });

    it('skips the guard when skipCheckoutGuard is true', async () => {
      const d = makeDeps();
      const guard = vi.fn(async () => ({ code: 'X', message: null, previousOrderUrl: null }));
      const out = await run(build(d, guard), { skipCheckoutGuard: true });
      expect(guard).not.toHaveBeenCalled();
      expect(out.providerIntentId).toBe('pi_1');
    });

    it('skips the guard when reusing an in-flight intent', async () => {
      const d = makeDeps();
      d.repo.findBySaleRef = vi.fn(async () => ({ id: 'int_existing', status: 'REQUIRES_PAYMENT', providerRef: { provider: 'STRIPE', providerIntentId: 'pi_x' } })) as any;
      const guard = vi.fn(async () => ({ code: 'X', message: null, previousOrderUrl: null }));
      const out = await run(build(d, guard));
      expect(out.intentId).toBe('int_existing');
      expect(guard).not.toHaveBeenCalled();
    });
  });
});
