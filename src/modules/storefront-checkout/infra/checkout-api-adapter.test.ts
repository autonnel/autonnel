import { describe, it, expect, vi } from 'vitest';
import { handleCheckoutRequest } from './checkout-api-adapter';

function fakeSurface() {
  return {
    submitCheckout: { execute: vi.fn(async () => ({ saleRef: 'sale_1', clientHandle: 'cs_1', status: 'awaiting_capture' })) },
    addToCart: { execute: vi.fn(async () => undefined) },
    applyCoupon: { execute: vi.fn(async () => ({ discountMinor: 200 })) },
    advanceStep: { execute: vi.fn(async () => 'upsell-1') },
    oneClickUpsell: { execute: vi.fn(async () => ({ saleRef: 's2', clientHandle: 'cs_2' })) },
    sessions: { verifyCookieValue: vi.fn(async () => 'sess_1'), signCookieValue: vi.fn(async () => 'sess_1.sig') },
  } as any;
}

describe('handleCheckoutRequest', () => {
  it('submit returns awaiting_capture + clientHandle, never paid (H1)', async () => {
    const res = await handleCheckoutRequest('submit', { buyer: {}, captureMethod: 'automatic' }, 'sess_1.sig', fakeSurface());
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ clientHandle: 'cs_1', status: 'awaiting_capture' });
    expect(res.body).not.toHaveProperty('paid');
  });

  it('rejects an action with a missing/invalid session cookie where one is required', async () => {
    const surface = fakeSurface();
    surface.sessions.verifyCookieValue = vi.fn(async () => null);
    const res = await handleCheckoutRequest('coupon', { code: 'X' }, 'tampered', surface);
    expect(res.status).toBe(401);
  });

  it('returns 400 for an unknown action', async () => {
    const res = await handleCheckoutRequest('bogus', {}, null, fakeSurface());
    expect(res.status).toBe(400);
  });

  it('rejects a malformed cart body with 400 before touching the domain', async () => {
    const surface = fakeSurface();
    const res = await handleCheckoutRequest('cart', {}, 'sess_1.sig', surface);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'invalid_request', message: 'Please choose a product before continuing.' });
    expect(surface.addToCart.execute).not.toHaveBeenCalled();
  });

  it('still forwards a well-formed cart body to the domain', async () => {
    const surface = fakeSurface();
    const res = await handleCheckoutRequest('cart', { variantExternalId: 'gid://v/1', quantity: 2 }, 'sess_1.sig', surface);
    expect(res.status).toBe(200);
    expect(surface.addToCart.execute).toHaveBeenCalledWith('sess_1', { variantExternalId: 'gid://v/1', quantity: 2, replace: false });
  });

  it('forwards replace only when it is literally true', async () => {
    const surface = fakeSurface();
    await handleCheckoutRequest('cart', { variantExternalId: 'v', quantity: 1, replace: true }, 'sess_1.sig', surface);
    await handleCheckoutRequest('cart', { variantExternalId: 'v', quantity: 1, replace: 'true' }, 'sess_1.sig', surface);
    expect(surface.addToCart.execute).toHaveBeenNthCalledWith(1, 'sess_1', { variantExternalId: 'v', quantity: 1, replace: true });
    expect(surface.addToCart.execute).toHaveBeenNthCalledWith(2, 'sess_1', { variantExternalId: 'v', quantity: 1, replace: false });
  });

  it('maps a domain with no bound payment account to 409', async () => {
    const surface = fakeSurface();
    surface.submitCheckout.execute = vi.fn(async () => {
      throw Object.assign(new Error('no payment account bound to this domain'), { name: 'NoPaymentAccountError' });
    });
    const res = await handleCheckoutRequest('submit', { buyer: {}, captureMethod: 'automatic' }, 'sess_1.sig', surface);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'no payment account bound to this domain', message: 'no payment account bound to this domain' });
  });

  it('maps a checkout block to 409 with the buyer message and previous order url', async () => {
    const surface = fakeSurface();
    surface.submitCheckout.execute = vi.fn(async () => {
      throw Object.assign(new Error('ORDER_LIMIT'), { name: 'CheckoutBlockedError', code: 'ORDER_LIMIT', buyerMessage: 'Limit reached', previousOrderUrl: 'https://x/o' });
    });
    const res = await handleCheckoutRequest('submit', { buyer: {}, captureMethod: 'automatic' }, 'sess_1.sig', surface);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'ORDER_LIMIT', message: 'Limit reached', previousOrderUrl: 'https://x/o' });
  });

  it('falls back to the code when a checkout block has no buyer message', async () => {
    const surface = fakeSurface();
    surface.submitCheckout.execute = vi.fn(async () => {
      throw Object.assign(new Error('ORDER_LIMIT'), { name: 'CheckoutBlockedError', code: 'ORDER_LIMIT', buyerMessage: null, previousOrderUrl: null });
    });
    const res = await handleCheckoutRequest('submit', { buyer: {}, captureMethod: 'automatic' }, 'sess_1.sig', surface);
    expect(res.body).toEqual({ error: 'ORDER_LIMIT', message: 'ORDER_LIMIT', previousOrderUrl: null });
  });

  it('maps a thrown domain error to a safe 422 without leaking internals', async () => {
    const surface = fakeSurface();
    surface.applyCoupon.execute = vi.fn(async () => { throw new Error('Subtotal below coupon minimum'); });
    const res = await handleCheckoutRequest('coupon', { code: 'X' }, 'sess_1.sig', surface);
    expect(res.status).toBe(422);
    expect(res.body.error).toBeDefined();
    expect(JSON.stringify(res.body)).not.toMatch(/stack/i);
  });

  it('carries the converted coupon minimum on a below-minimum apply', async () => {
    const { SubtotalBelowMinimumError } = await import('../domain/services/coupon-evaluation-service');
    const surface = fakeSurface();
    surface.applyCoupon.execute = vi.fn(async () => { throw new SubtotalBelowMinimumError(6650, 'EUR'); });
    const res = await handleCheckoutRequest('coupon', { code: 'MIN70' }, 'sess_1.sig', surface);
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ message: 'Subtotal below coupon minimum', minOrder: { amountMinor: 6650, currencyCode: 'EUR' } });
  });
});
