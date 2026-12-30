import { describe, it, expect, vi } from 'vitest';
import { PayPalProviderAdapter } from '../paypal-provider.adapter';
import { CaptureDeclinedError, CapturePendingError } from '../../../domain/errors';
import { createPaymentProvider } from '../provider-factory';
import { StripeProviderAdapter } from '../stripe-provider.adapter';

const BASE = 'https://api-m.sandbox.paypal.com';

function routedFetch(routes: Record<string, unknown>) {
  return vi.fn(async (url: string) => {
    const u = String(url);
    if (u.includes('/v1/oauth2/token')) {
      return new Response(JSON.stringify({ access_token: 'tok_1' }), { status: 200 });
    }
    for (const [match, body] of Object.entries(routes)) {
      if (u.includes(match)) return new Response(JSON.stringify(body), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  });
}

const cfg = (fetchFn: typeof fetch) => ({ clientId: 'cid', clientSecret: 'sec', baseUrl: BASE, webhookId: 'wh_1', fetchFn });

describe('PayPalProviderAdapter', () => {
  it('createIntent shows the sale domain\'s store name in the PayPal checkout', async () => {
    let postBody: any;
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/v1/oauth2/token')) return new Response(JSON.stringify({ access_token: 't' }), { status: 200 });
      if (init?.method === 'POST') postBody = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ id: 'o1', links: [{ rel: 'approve', href: 'https://paypal.com/a' }] }), { status: 200 });
    });
    const adapter = new PayPalProviderAdapter(cfg(fetchFn as never));
    await adapter.createIntent({ amountMinor: 100, currencyCode: 'USD', captureMethod: 'automatic', idempotencyKey: 'k', saleRef: 's', context: { buyer: {}, lines: [], brandName: 'Shop B' } });
    expect(postBody.payment_source.paypal.experience_context.brand_name).toBe('Shop B');
    await adapter.createIntent({ amountMinor: 100, currencyCode: 'USD', captureMethod: 'automatic', idempotencyKey: 'k2', saleRef: 's2' });
    expect(postBody.payment_source.paypal.experience_context).not.toHaveProperty('brand_name');
  });

  it('createIntent posts a CAPTURE order that requires immediate payment and returns an approval_url ClientHandle', async () => {
    let postBody: any;
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/v1/oauth2/token')) return new Response(JSON.stringify({ access_token: 'tok_1' }), { status: 200 });
      if (init?.method === 'POST') postBody = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ id: 'order_1', links: [{ rel: 'approve', href: 'https://paypal.com/approve/order_1' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const adapter = new PayPalProviderAdapter(cfg(fetchFn));
    const out = await adapter.createIntent({ amountMinor: 1999, currencyCode: 'USD', captureMethod: 'automatic', idempotencyKey: 'k1', saleRef: 'sale_1' });
    expect(out.providerRef.providerIntentId).toBe('order_1');
    expect(out.clientHandle.kind).toBe('approval_url');
    expect(out.clientHandle.value).toBe('https://paypal.com/approve/order_1');
    expect(postBody.payment_source.paypal.experience_context.payment_method_preference).toBe('IMMEDIATE_PAYMENT_REQUIRED');
  });

  it('createIntent for Card Fields asks for 3DS when required instead of a PayPal wallet source', async () => {
    let postBody: any;
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/v1/oauth2/token')) return new Response(JSON.stringify({ access_token: 't' }), { status: 200 });
      if (init?.method === 'POST') postBody = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ id: 'o_card', status: 'CREATED', links: [] }), { status: 200 });
    });
    const adapter = new PayPalProviderAdapter(cfg(fetchFn as never));
    const returnUrl = 'https://shop.test/api/shop/payment/return/paypal?saleRef=s';
    const out = await adapter.createIntent({ amountMinor: 100, currencyCode: 'USD', captureMethod: 'automatic', idempotencyKey: 'k', saleRef: 's', context: { buyer: {}, lines: [], instrument: 'card', returnUrl, brandName: 'Shop B' } });
    expect(out.providerRef.providerIntentId).toBe('o_card');
    expect(postBody.payment_source).not.toHaveProperty('paypal');
    expect(postBody.payment_source.card.attributes.verification.method).toBe('SCA_WHEN_REQUIRED');
    expect(postBody.payment_source.card.experience_context).toEqual({ return_url: returnUrl, cancel_url: returnUrl });
  });

  // Regression: with no injected fetchFn the default must invoke global fetch unbound. Node's fetch
  // tolerates any `this`; Workers rejects a non-global `this` with "Illegal invocation". The buggy
  // `?? fetch` default called it with this=adapter, which broke PayPal order creation in production.
  it('invokes global fetch with a Workers-safe this binding when no fetchFn is injected', async () => {
    const realFetch = globalThis.fetch;
    const strictFetch = function (this: unknown, url: string) {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError('Illegal invocation: function called with incorrect `this` reference.');
      }
      const body = String(url).includes('/v1/oauth2/token')
        ? { access_token: 'tok_1' }
        : { id: 'order_1', links: [{ rel: 'approve', href: 'https://paypal.com/approve/order_1' }] };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    };
    globalThis.fetch = strictFetch as unknown as typeof fetch;
    try {
      const adapter = new PayPalProviderAdapter({ clientId: 'cid', clientSecret: 'sec', baseUrl: BASE, webhookId: 'wh_1' });
      const out = await adapter.createIntent({ amountMinor: 1999, currencyCode: 'USD', captureMethod: 'automatic', idempotencyKey: 'k1', saleRef: 'sale_1' });
      expect(out.providerRef.providerIntentId).toBe('order_1');
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('capture posts to the order capture endpoint and normalizes the capture', async () => {
    const fetchFn = routedFetch({
      '/capture': { purchase_units: [{ payments: { captures: [{ id: 'cap_1', status: 'COMPLETED', amount: { value: '19.99', currency_code: 'USD' }, create_time: '2026-06-04T00:00:00Z' }] } }] },
    }) as unknown as typeof fetch;
    const adapter = new PayPalProviderAdapter(cfg(fetchFn));
    const out = await adapter.capture('order_1', 'k1');
    expect(out.providerChargeId).toBe('cap_1');
    expect(out.capturedAmountMinor).toBe(1999);
    expect(out.currencyCode).toBe('USD');
  });

  it('capture and getIntent keep the card brand and last digits of a card payment', async () => {
    const order = {
      status: 'COMPLETED',
      payment_source: { card: { brand: 'VISA', last_digits: '7704', type: 'CREDIT' } },
      purchase_units: [{ payments: { captures: [{ id: 'cap_1', status: 'COMPLETED', amount: { value: '19.99', currency_code: 'USD' }, create_time: '2026-06-04T00:00:00Z' }] } }],
    };
    const adapter = new PayPalProviderAdapter(cfg(routedFetch({ '/v2/checkout/orders': order }) as unknown as typeof fetch));
    expect(await adapter.capture('order_1', 'k1')).toMatchObject({ cardBrand: 'VISA', last4: '7704' });
    expect((await adapter.getIntent('order_1')).capture).toMatchObject({ cardBrand: 'VISA', last4: '7704' });
  });

  it('capture leaves the card empty for a PayPal wallet payment', async () => {
    const fetchFn = routedFetch({ '/capture': { payment_source: { paypal: { email_address: 'a@b.co' } }, purchase_units: [{ payments: { captures: [{ id: 'cap_1', status: 'COMPLETED', amount: { value: '1.00', currency_code: 'USD' } }] } }] } });
    const out = await new PayPalProviderAdapter(cfg(fetchFn as unknown as typeof fetch)).capture('order_1', 'k1');
    expect(out.cardBrand).toBeUndefined();
    expect(out.last4).toBeUndefined();
  });

  function captureFetch(captureStatus: number, captureBody: unknown, orderBody?: unknown) {
    return vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/v1/oauth2/token')) return new Response(JSON.stringify({ access_token: 'tok_1' }), { status: 200 });
      if (u.endsWith('/capture') && init?.method === 'POST') return new Response(JSON.stringify(captureBody), { status: captureStatus });
      return new Response(JSON.stringify(orderBody ?? {}), { status: 200 });
    }) as unknown as typeof fetch;
  }

  it('capture throws the PayPal error instead of returning a zero-amount capture when PayPal rejects it', async () => {
    const adapter = new PayPalProviderAdapter(cfg(captureFetch(422, { name: 'UNPROCESSABLE_ENTITY', message: 'The requested action could not be performed', details: [{ issue: 'INSTRUMENT_DECLINED' }] })));
    await expect(adapter.capture('order_1', 'k1')).rejects.toThrow(/PayPal capture failed \(422\).*INSTRUMENT_DECLINED/);
  });

  it('capture throws when a successful response carries no capture id', async () => {
    const adapter = new PayPalProviderAdapter(cfg(captureFetch(201, { status: 'PAYER_ACTION_REQUIRED', purchase_units: [{}] })));
    await expect(adapter.capture('order_1', 'k1')).rejects.toThrow(/PayPal capture failed/);
  });

  it('capture returns the existing capture when the order was already captured', async () => {
    const completed = { status: 'COMPLETED', purchase_units: [{ payments: { captures: [{ id: 'cap_9', status: 'COMPLETED', amount: { value: '5.00', currency_code: 'USD' }, create_time: '2026-06-04T00:00:00Z' }] } }] };
    const adapter = new PayPalProviderAdapter(cfg(captureFetch(422, { name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'ORDER_ALREADY_CAPTURED' }] }, completed)));
    const out = await adapter.capture('order_1', 'k2');
    expect(out.providerChargeId).toBe('cap_9');
    expect(out.capturedAmountMinor).toBe(500);
  });

  const orderWith = (...statuses: string[]) => ({
    status: 'COMPLETED',
    purchase_units: [{ payments: { captures: statuses.map((status, i) => ({
      id: `cap_${i + 1}`, status, amount: { value: '25.00', currency_code: 'USD' }, create_time: '2026-06-04T00:00:00Z',
      processor_response: { cvv_code: 'M', response_code: '9500' },
    })) } }],
  });

  it.each(['DECLINED', 'FAILED', 'REFUNDED'])('capture rejects a %s capture even though it has an id and amount', async (status) => {
    const adapter = new PayPalProviderAdapter(cfg(captureFetch(201, orderWith(status))));
    const err = await adapter.capture('order_1', 'k1').catch((e) => e);
    expect(err).toBeInstanceOf(CaptureDeclinedError);
    expect(err.message).toContain(status);
    expect(err.message).toContain('9500');
  });

  it('capture rejects a declined capture found on an already captured order', async () => {
    const already = { name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'ORDER_ALREADY_CAPTURED' }] };
    const adapter = new PayPalProviderAdapter(cfg(captureFetch(422, already, orderWith('DECLINED'))));
    await expect(adapter.capture('order_1', 'k1')).rejects.toBeInstanceOf(CaptureDeclinedError);
  });

  it.each(['PENDING', 'SOMETHING_NEW'])('capture reports a %s capture as pending', async (status) => {
    const adapter = new PayPalProviderAdapter(cfg(captureFetch(201, orderWith(status), orderWith(status))));
    await expect(adapter.capture('order_1', 'k1')).rejects.toBeInstanceOf(CapturePendingError);
  });

  it('capture re-reads the order when a replayed response still says pending', async () => {
    const adapter = new PayPalProviderAdapter(cfg(captureFetch(201, orderWith('PENDING'), orderWith('COMPLETED'))));
    expect((await adapter.capture('order_1', 'k1')).capturedAmountMinor).toBe(2500);
  });

  it('capture picks the completed capture when an earlier one was declined', async () => {
    const adapter = new PayPalProviderAdapter(cfg(captureFetch(201, orderWith('DECLINED', 'COMPLETED'))));
    expect((await adapter.capture('order_1', 'k1')).providerChargeId).toBe('cap_2');
  });

  it.each([['DECLINED', 'FAILED'], ['PENDING', 'PENDING'], ['COMPLETED', 'CAPTURED']])('getIntent maps a %s capture to %s', async (status, expected) => {
    const adapter = new PayPalProviderAdapter(cfg(captureFetch(200, {}, orderWith(status))));
    const out = await adapter.getIntent('order_1');
    expect(out.status).toBe(expected);
    expect(Boolean(out.capture)).toBe(expected === 'CAPTURED');
  });

  it('capture extracts the express payer (email, name, phone, shipping address)', async () => {
    const fetchFn = routedFetch({
      '/capture': {
        payer: { email_address: 'buyer@paypal.com', name: { given_name: 'Pat', surname: 'Payer' }, phone: { phone_number: { national_number: '5405551234' } } },
        purchase_units: [{
          shipping: { name: { full_name: 'Pat Payer' }, address: { address_line_1: '5 Main', admin_area_2: 'NYC', admin_area_1: 'NY', country_code: 'US', postal_code: '10001' } },
          payments: { captures: [{ id: 'cap_1', status: 'COMPLETED', amount: { value: '19.99', currency_code: 'USD' }, create_time: '2026-06-04T00:00:00Z' }] },
        }],
      },
    }) as unknown as typeof fetch;
    const adapter = new PayPalProviderAdapter(cfg(fetchFn));
    const out = await adapter.capture('order_1', 'k1');
    expect(out.payer?.email).toBe('buyer@paypal.com');
    expect(out.payer?.name).toBe('Pat Payer');
    expect(out.payer?.phone).toBe('5405551234');
    expect(out.payer?.address?.line1).toBe('5 Main');
    expect(out.payer?.address?.countryCode).toBe('US');
  });

  it('patchOrderAmount PATCHes the purchase-unit amount with the merged total', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/v1/oauth2/token')) return new Response(JSON.stringify({ access_token: 'tok_1' }), { status: 200 });
      calls.push({ url: u, init });
      if (init?.method === 'PATCH') return new Response(null, { status: 204 });
      return new Response(JSON.stringify({ purchase_units: [{ reference_id: 'default' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const adapter = new PayPalProviderAdapter(cfg(fetchFn));
    await adapter.patchOrderAmount('order_1', 'USD', 5950);
    const patch = calls.find((c) => c.init?.method === 'PATCH');
    expect(patch).toBeTruthy();
    const ops = JSON.parse(String(patch!.init!.body));
    expect(ops[0].op).toBe('replace');
    expect(ops[0].path).toContain('/amount');
    expect(ops[0].value.value).toBe('59.50');
    expect(ops[0].value.currency_code).toBe('USD');
  });

  it('getPayerEmail reads payer.email_address from the order and returns null when absent', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const make = (body: unknown) => vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/v1/oauth2/token')) return new Response(JSON.stringify({ access_token: 'tok_1' }), { status: 200 });
      calls.push({ url: u, init });
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    const withEmail = new PayPalProviderAdapter(cfg(make({ payer: { email_address: 'Buyer@Example.com' } })));
    expect(await withEmail.getPayerEmail('ORDER1')).toBe('Buyer@Example.com');
    expect(calls[0].url).toContain('/v2/checkout/orders/ORDER1');
    expect(new Headers(calls[0].init?.headers).get('Authorization')).toBe('Bearer tok_1');
    const without = new PayPalProviderAdapter(cfg(make({})));
    expect(await without.getPayerEmail('ORDER1')).toBeNull();
  });

  it('refund posts to the capture refund endpoint and returns a refund ref', async () => {
    const fetchFn = routedFetch({ '/refund': { id: 're_1' } }) as unknown as typeof fetch;
    const adapter = new PayPalProviderAdapter(cfg(fetchFn));
    const out = await adapter.refund({ providerChargeId: 'cap_1', amountMinor: 500, currencyCode: 'USD', idempotencyKey: 'r1' });
    expect(out.providerRefundRef).toBe('re_1');
  });

  it('verifyWebhookSignature returns true only when the API reports SUCCESS', async () => {
    const ok = new PayPalProviderAdapter(cfg(routedFetch({ '/verify-webhook-signature': { verification_status: 'SUCCESS' } }) as unknown as typeof fetch));
    const bad = new PayPalProviderAdapter(cfg(routedFetch({ '/verify-webhook-signature': { verification_status: 'FAILURE' } }) as unknown as typeof fetch));
    const body = JSON.stringify({ id: 'evt_1' });
    const headers = { 'paypal-transmission-id': 't', 'paypal-transmission-sig': 's', 'paypal-transmission-time': 'now', 'paypal-cert-url': 'c', 'paypal-auth-algo': 'a' };
    expect(await ok.verifyWebhookSignature(body, headers, 'unused')).toBe(true);
    expect(await bad.verifyWebhookSignature(body, headers, 'unused')).toBe(false);
  });

  it('parseWebhook normalizes a PAYMENT.CAPTURE.COMPLETED event', () => {
    const adapter = new PayPalProviderAdapter(cfg(vi.fn() as unknown as typeof fetch));
    const body = JSON.stringify({ id: 'evt_1', event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { id: 'cap_1', status: 'COMPLETED', amount: { value: '19.99', currency_code: 'USD' }, supplementary_data: { related_ids: { order_id: 'order_1' } } } });
    const parsed = adapter.parseWebhook(body);
    expect(parsed.type).toBe('PAYMENT_CAPTURED');
    expect(parsed.providerIntentId).toBe('order_1');
    expect(parsed.providerChargeId).toBe('cap_1');
    expect(parsed.capturedAmountMinor).toBe(1999);
    expect(parsed.currencyCode).toBe('USD');
  });
});

describe('createPaymentProvider factory', () => {
  it('builds a StripeProviderAdapter for STRIPE', () => {
    expect(createPaymentProvider('STRIPE', { secretKey: 'sk_test' })).toBeInstanceOf(StripeProviderAdapter);
  });
  it('builds a PayPalProviderAdapter for PAYPAL', () => {
    expect(createPaymentProvider('PAYPAL', { clientId: 'c', clientSecret: 's', webhookId: 'w' })).toBeInstanceOf(PayPalProviderAdapter);
  });
  it('throws on an unknown PSP slug', () => {
    expect(() => createPaymentProvider('VENMO' as never, {})).toThrow('Unknown PSP');
  });
});

describe('PayPalProviderAdapter token cache', () => {
  function memoryTokenCache() {
    const store = new Map<string, { token: string; ttl: number }>();
    return {
      store,
      get: vi.fn(async (key: string) => store.get(key)?.token ?? null),
      set: vi.fn(async (key: string, token: string, ttl: number) => { store.set(key, { token, ttl }); }),
      delete: vi.fn(async (key: string) => { store.delete(key); }),
    };
  }

  function tokenFetch(tokens: string[], orderStatus: (auth: string) => number) {
    let issued = 0;
    return vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/v1/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: tokens[issued++], expires_in: 32400 }), { status: 200 });
      }
      const auth = (init?.headers as Record<string, string>).Authorization;
      const status = orderStatus(auth);
      return new Response(JSON.stringify(status === 200 ? { status: 'APPROVED' } : { name: 'AUTHENTICATION_FAILURE' }), { status });
    });
  }

  const tokenCalls = (fetchFn: ReturnType<typeof vi.fn>) => fetchFn.mock.calls.filter(([u]) => String(u).includes('/v1/oauth2/token')).length;

  it('reuses one token across calls and expires it before PayPal does', async () => {
    const cache = memoryTokenCache();
    const fetchFn = tokenFetch(['tok_a'], () => 200);
    const adapter = new PayPalProviderAdapter({ ...cfg(fetchFn as never), tokenCache: cache });
    await adapter.getIntent('O-1');
    await adapter.getIntent('O-2');
    expect(tokenCalls(fetchFn)).toBe(1);
    expect([...cache.store.values()]).toEqual([{ token: 'tok_a', ttl: 32100 }]);
  });

  it('does not share tokens between different credentials', async () => {
    const cache = memoryTokenCache();
    const a = new PayPalProviderAdapter({ ...cfg(tokenFetch(['tok_a'], () => 200) as never), tokenCache: cache });
    const b = new PayPalProviderAdapter({ ...cfg(tokenFetch(['tok_b'], () => 200) as never), clientSecret: 'other', tokenCache: cache });
    await a.getIntent('O-1');
    await b.getIntent('O-1');
    expect(cache.store.size).toBe(2);
  });

  it('issues the same cached token checkout uses', async () => {
    const cache = memoryTokenCache();
    const fetchFn = tokenFetch(['tok_a'], () => 200);
    const adapter = new PayPalProviderAdapter({ ...cfg(fetchFn as never), tokenCache: cache });
    await adapter.getIntent('O-1');
    expect(await adapter.issueAccessToken()).toBe('tok_a');
    expect(tokenCalls(fetchFn)).toBe(1);
  });

  it('drops a revoked cached token on 401 and retries once with a fresh one', async () => {
    const cache = memoryTokenCache();
    const fetchFn = tokenFetch(['tok_old', 'tok_new'], (auth) => (auth === 'Bearer tok_old' ? 401 : 200));
    const adapter = new PayPalProviderAdapter({ ...cfg(fetchFn as never), tokenCache: cache });
    const result = await adapter.getIntent('O-1');
    expect(result).toEqual({ status: 'APPROVED' });
    expect(tokenCalls(fetchFn)).toBe(2);
    expect([...cache.store.values()][0].token).toBe('tok_new');
  });
});
