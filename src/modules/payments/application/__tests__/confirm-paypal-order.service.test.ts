import { describe, it, expect, vi } from 'vitest';
import { ConfirmPayPalOrderService } from '../confirm-paypal-order.service';
import { PaymentIntent } from '../../domain/payment-intent';
import { SaleRef, CaptureMethod } from '../../domain/value-objects';
import { CaptureDeclinedError, CapturePendingError } from '../../domain/errors';
import { Money } from '../../../shared-kernel/money';

function makeIntent(opts: { authorized?: boolean } = {}): PaymentIntent {
  const intent = PaymentIntent.create({ id: 'int_1', saleRef: SaleRef.of('sale_1'), provider: 'PAYPAL', amount: Money.of(1999, 'USD'), captureMethod: CaptureMethod.AUTOMATIC });
  intent.bindProvider({ provider: 'PAYPAL', providerIntentId: 'order_1' } as never);
  if (opts.authorized) { intent.markAuthorized(); intent.setCaptureDeferred(true); }
  return intent;
}

function makeDeps(intent: PaymentIntent | null) {
  const provider = {
    slug: 'PAYPAL' as const,
    capture: vi.fn(async () => ({ providerChargeId: 'cap_1', capturedAmountMinor: 5950, currencyCode: 'USD', capturedAt: new Date().toISOString() })),
    createIntent: vi.fn(), authorize: vi.fn(), confirmIntent: vi.fn(), cancel: vi.fn(), getIntent: vi.fn(), refund: vi.fn(),
    verifyWebhookSignature: vi.fn(), parseWebhook: vi.fn(),
  };
  const intentRepo = {
    findBySaleRef: vi.fn(async () => intent), save: vi.fn(),
    findById: vi.fn(), findByProviderRef: vi.fn(), findStaleProcessing: vi.fn(), findDeferredOlderThan: vi.fn(), updateCheckoutSnapshotBySaleRef: vi.fn(),
  };
  const events = { publish: vi.fn() };
  return { provider, intentRepo, events };
}

describe('ConfirmPayPalOrderService', () => {
  it('approve with defer marks AUTHORIZED + captureDeferred WITHOUT capturing or publishing', async () => {
    const intent = makeIntent();
    const d = makeDeps(intent);
    const svc = new ConfirmPayPalOrderService({ providerForIntent: async () => d.provider as never, intentRepo: d.intentRepo as never, events: d.events as never });

    const out = await svc.approve({ saleRef: 'sale_1', defer: true });

    expect(out).toEqual({ status: 'succeeded', deferred: true });
    expect(d.provider.capture).not.toHaveBeenCalled();
    expect(d.events.publish).not.toHaveBeenCalled();
    expect(intent.status).toBe('AUTHORIZED');
    expect(intent.captureDeferred).toBe(true);
    expect(d.intentRepo.save).toHaveBeenCalledOnce();
  });

  it('approve without defer captures and publishes payment.captured (unchanged path)', async () => {
    const intent = makeIntent();
    const d = makeDeps(intent);
    const svc = new ConfirmPayPalOrderService({ providerForIntent: async () => d.provider as never, intentRepo: d.intentRepo as never, events: d.events as never });

    const out = await svc.approve({ saleRef: 'sale_1' });

    expect(out.status).toBe('succeeded');
    expect(d.provider.capture).toHaveBeenCalledOnce();
    expect(d.events.publish).toHaveBeenCalledOnce();
    expect(intent.status).toBe('CAPTURED');
  });

  it('captureNow captures a deferred AUTHORIZED order, clears the flag, publishes', async () => {
    const intent = makeIntent({ authorized: true });
    const d = makeDeps(intent);
    const svc = new ConfirmPayPalOrderService({ providerForIntent: async () => d.provider as never, intentRepo: d.intentRepo as never, events: d.events as never });

    const out = await svc.captureNow({ saleRef: 'sale_1' });

    expect(out.status).toBe('succeeded');
    expect(d.provider.capture).toHaveBeenCalledOnce();
    expect(d.events.publish).toHaveBeenCalledOnce();
    expect(intent.status).toBe('CAPTURED');
    expect(intent.captureDeferred).toBe(false);
  });

  it('captureNow refuses when the intent is not AUTHORIZED', async () => {
    const intent = makeIntent(); // REQUIRES_PAYMENT
    const d = makeDeps(intent);
    const svc = new ConfirmPayPalOrderService({ providerForIntent: async () => d.provider as never, intentRepo: d.intentRepo as never, events: d.events as never });

    const out = await svc.captureNow({ saleRef: 'sale_1' });

    expect(out.status).toBe('failed');
    expect(d.provider.capture).not.toHaveBeenCalled();
  });

  function serviceWith(intent: PaymentIntent, capture: () => Promise<unknown>) {
    const d = makeDeps(intent);
    d.provider.capture.mockImplementation(capture as never);
    const svc = new ConfirmPayPalOrderService({ providerForIntent: async () => d.provider as never, intentRepo: d.intentRepo as never, events: d.events as never });
    return { d, svc };
  }

  it.each([false, true])('a declined capture fails the intent and never publishes payment.captured (deferred=%s)', async (authorized) => {
    const intent = makeIntent({ authorized });
    const { d, svc } = serviceWith(intent, async () => { throw new CaptureDeclinedError('DECLINED 9500'); });

    const out = authorized ? await svc.captureNow({ saleRef: 'sale_1' }) : await svc.approve({ saleRef: 'sale_1' });

    expect(out).toEqual({ status: 'failed', error: 'payment_declined' });
    expect(intent.status).toBe('FAILED');
    expect(intent.captureDeferred).toBe(false);
    expect(d.intentRepo.save).toHaveBeenCalledOnce();
    expect(d.events.publish).not.toHaveBeenCalled();
  });

  it('a pending capture creates no order until a later sweep sees it completed', async () => {
    const intent = makeIntent();
    const { d, svc } = serviceWith(intent, async () => { throw new CapturePendingError('PENDING'); });

    expect(await svc.approve({ saleRef: 'sale_1' })).toEqual({ status: 'pending' });
    expect(intent.status).toBe('AUTHORIZED');
    expect(intent.captureDeferred).toBe(true);
    expect(d.events.publish).not.toHaveBeenCalled();

    d.provider.capture.mockResolvedValue({ providerChargeId: 'cap_1', capturedAmountMinor: 1999, currencyCode: 'USD', capturedAt: new Date().toISOString() });
    expect(await svc.captureNow({ saleRef: 'sale_1' })).toEqual({ status: 'succeeded' });
    expect(intent.status).toBe('CAPTURED');
    expect(d.events.publish).toHaveBeenCalledOnce();
  });

  it('leaves the intent untouched when the provider call itself breaks', async () => {
    const intent = makeIntent();
    const { d, svc } = serviceWith(intent, async () => { throw new Error('network'); });
    await expect(svc.approve({ saleRef: 'sale_1' })).rejects.toThrow('network');
    expect(intent.status).toBe('REQUIRES_PAYMENT');
    expect(d.intentRepo.save).not.toHaveBeenCalled();
  });

  describe('checkout guard after approval', () => {
    const deferredSnapshot = { buyer: { channel: 'email', normalized: 'deferred@express.invalid' }, visitorId: 'v1', host: 'shop.test', funnelId: 'f1' };
    const knownSnapshot = { buyer: { channel: 'email', normalized: 'known@example.com' }, visitorId: 'v1', host: 'shop.test', funnelId: 'f1' };
    const denial = { code: 'ORDER_LIMIT_REACHED', message: 'Limit reached', previousOrderUrl: 'https://x/o/1' };

    function setup(snapshot: unknown, opts: { guard?: any; payerEmail?: any } = {}) {
      const intent = PaymentIntent.create({ id: 'int_1', saleRef: SaleRef.of('sale_1'), provider: 'PAYPAL', amount: Money.of(1999, 'USD'), captureMethod: CaptureMethod.AUTOMATIC, checkoutSnapshot: snapshot });
      intent.bindProvider({ provider: 'PAYPAL', providerIntentId: 'order_1' } as never);
      const d = makeDeps(intent);
      const provider = { ...d.provider, getPayerEmail: opts.payerEmail ?? vi.fn(async () => 'Payer@Example.com') };
      const guard = opts.guard ?? vi.fn(async () => denial);
      const svc = new ConfirmPayPalOrderService({ providerForIntent: async () => provider as never, intentRepo: d.intentRepo as never, events: d.events as never, checkoutGuard: guard });
      return { intent, d, provider, guard, svc };
    }

    it.each([true, false])('denies, cancels and skips capture/defer (defer=%s)', async (defer) => {
      const { intent, d, provider, guard, svc } = setup(deferredSnapshot);
      const out = await svc.approve({ saleRef: 'sale_1', defer });
      expect(out).toEqual({ status: 'failed', error: 'ORDER_LIMIT_REACHED', message: 'Limit reached', previousOrderUrl: 'https://x/o/1' });
      expect(guard).toHaveBeenCalledWith({
        email: 'payer@example.com', visitorId: 'v1', host: 'shop.test', funnelId: 'f1',
        provider: 'PAYPAL', amountMinor: 1999, currencyCode: 'USD', stage: 'approve', excludeSaleRef: 'sale_1',
      });
      expect(provider.getPayerEmail).toHaveBeenCalledWith('order_1');
      expect(provider.capture).not.toHaveBeenCalled();
      expect(d.events.publish).not.toHaveBeenCalled();
      expect(intent.status).toBe('CANCELED');
      expect(intent.captureDeferred).toBe(false);
      expect(d.intentRepo.save).toHaveBeenCalledOnce();
    });

    it.each([true, false])('never captures a CANCELED intent on a retry after a denial (defer=%s)', async (defer) => {
      const guard = vi.fn().mockResolvedValueOnce(denial).mockResolvedValue(null);
      const { intent, d, provider, svc } = setup(deferredSnapshot, { guard });
      await svc.approve({ saleRef: 'sale_1', defer });
      const retry = await svc.approve({ saleRef: 'sale_1', defer });
      expect(retry).toEqual({ status: 'failed', error: 'intent_canceled' });
      expect(provider.capture).not.toHaveBeenCalled();
      expect(guard).toHaveBeenCalledOnce();
      expect(d.events.publish).not.toHaveBeenCalled();
      expect(intent.status).toBe('CANCELED');
    });

    it('fails a FAILED intent without calling the provider', async () => {
      const { intent, provider, guard, svc } = setup(deferredSnapshot, { guard: vi.fn(async () => null) });
      intent.markFailed();
      expect(await svc.approve({ saleRef: 'sale_1' })).toEqual({ status: 'failed', error: 'intent_failed' });
      expect(provider.capture).not.toHaveBeenCalled();
      expect(provider.getPayerEmail).not.toHaveBeenCalled();
      expect(guard).not.toHaveBeenCalled();
    });

    it('does not run the guard when the buyer email was known at submit', async () => {
      const { guard, provider, svc } = setup(knownSnapshot);
      const out = await svc.approve({ saleRef: 'sale_1' });
      expect(out.status).toBe('succeeded');
      expect(guard).not.toHaveBeenCalled();
      expect(provider.getPayerEmail).not.toHaveBeenCalled();
    });

    it('continues when the guard allows', async () => {
      const { svc, provider } = setup(deferredSnapshot, { guard: vi.fn(async () => null) });
      expect((await svc.approve({ saleRef: 'sale_1' })).status).toBe('succeeded');
      expect(provider.capture).toHaveBeenCalledOnce();
    });

    it('continues when the guard throws', async () => {
      const { svc, provider } = setup(deferredSnapshot, { guard: vi.fn(async () => { throw new Error('boom'); }) });
      expect((await svc.approve({ saleRef: 'sale_1' })).status).toBe('succeeded');
      expect(provider.capture).toHaveBeenCalledOnce();
    });

    it('continues when getPayerEmail throws or returns null', async () => {
      const a = setup(deferredSnapshot, { payerEmail: vi.fn(async () => { throw new Error('net'); }) });
      expect((await a.svc.approve({ saleRef: 'sale_1' })).status).toBe('succeeded');
      expect(a.guard).not.toHaveBeenCalled();
      const b = setup(deferredSnapshot, { payerEmail: vi.fn(async () => null) });
      expect((await b.svc.approve({ saleRef: 'sale_1' })).status).toBe('succeeded');
      expect(b.guard).not.toHaveBeenCalled();
    });
  });
});
