import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

describe('checkout orchestrator cart sync', () => {
  // Each test boots a fresh orchestrator; listeners of earlier instances must not answer its events.
  const registered: Array<[string, EventListenerOrEventListenerObject]> = [];
  const nativeAdd = window.addEventListener.bind(window);
  beforeEach(() => {
    vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
      registered.push([type, listener]);
      nativeAdd(type, listener, opts);
    }) as typeof window.addEventListener);
    vi.resetModules();
    window.__AUTONNEL_PAGE_TYPE__ = 'CHECKOUT';
    window.__AUTONNEL_PAGE_SLUG__ = 'checkout-eur';
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    for (const [type, listener] of registered.splice(0)) window.removeEventListener(type, listener);
    document.querySelector('[data-autonnel-order-limit]')?.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('announces a cart line the server rejected so the page stops offering it', async () => {
    vi.stubGlobal('fetch', vi.fn(async (path: string) => {
      if (path === '/api/checkout/session') return jsonResponse(200, {});
      return jsonResponse(422, { error: 'Variant is not sellable' });
    }));
    const rejected: unknown[] = [];
    window.addEventListener('autonnel:cartLineRejected', (e) => rejected.push((e as CustomEvent).detail));

    await import('./checkout-orchestrator');
    window.dispatchEvent(
      new CustomEvent('autonnel:productsSelected', {
        detail: { currency: 'EUR', products: [{ id: 'mask-1', productId: 'p-mask', price: 15, quantity: 1 }] },
      }),
    );

    await vi.waitFor(() => expect(rejected).toHaveLength(1));
    expect(rejected[0]).toMatchObject({ variantId: 'mask-1' });
    expect(window.__AUTONNEL_PRODUCTS__).toEqual([]);
  });

  describe('order limit', () => {
    const modalText = () => document.querySelector('[data-autonnel-order-limit]')?.textContent ?? '';

    async function boot(submit: () => Response) {
      vi.stubGlobal('fetch', vi.fn(async (path: string) => {
        if (path === '/api/checkout/submit') return submit();
        return jsonResponse(200, {});
      }));
      document.body.innerHTML = '<div class="landing-page" data-language="en"></div>';
      await import('./checkout-orchestrator');
      const events: Array<Record<string, unknown>> = [];
      window.addEventListener('autonnel:showPaymentError', (e) => events.push((e as CustomEvent).detail));
      return events;
    }

    async function selectProduct() {
      window.dispatchEvent(
        new CustomEvent('autonnel:productsSelected', {
          detail: { currency: 'EUR', products: [{ id: 'mask-1', productId: 'p-mask', price: 15, quantity: 1 }] },
        }),
      );
      await new Promise((r) => setTimeout(r, 20));
    }
    const submitWith = (body: unknown) => () => jsonResponse(409, body);

    it('opens the modal with the translated default on submit', async () => {
      const events = await boot(submitWith({ error: 'ORDER_LIMIT_REACHED', message: 'ORDER_LIMIT_REACHED', previousOrderUrl: 'https://x/t?orderId=s1' }));
      await selectProduct();
      window.dispatchEvent(new CustomEvent('autonnel:paypalCreateOrder', { detail: { type: 'paypal' } }));
      await vi.waitFor(() => expect(modalText()).toContain('You have reached the order limit. You can view your previous order.'));
      expect(document.querySelector('[data-autonnel-order-limit]')?.textContent).toContain('View my order');
      expect(events.some((d) => d.code === 'ORDER_LIMIT_REACHED')).toBe(true);
    });

    it('prefers the limit message and reason over a stale cart error', async () => {
      vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
        if (path === '/api/checkout/submit') return jsonResponse(409, { error: 'ORDER_LIMIT_REACHED', message: 'ORDER_LIMIT_REACHED', previousOrderUrl: null });
        if (path === '/api/checkout/cart' && String(init?.body).includes('bad-1')) return jsonResponse(422, { error: 'Variant is not sellable' });
        return jsonResponse(200, {});
      }));
      document.body.innerHTML = '<div class="landing-page" data-language="en"></div>';
      await import('./checkout-orchestrator');
      const events: Array<Record<string, unknown>> = [];
      window.addEventListener('autonnel:showPaymentError', (e) => events.push((e as CustomEvent).detail));
      window.dispatchEvent(
        new CustomEvent('autonnel:productsSelected', {
          detail: {
            currency: 'EUR',
            products: [
              { id: 'mask-1', productId: 'p-mask', price: 15, quantity: 1 },
              { id: 'bad-1', productId: 'p-bad', price: 15, quantity: 1 },
            ],
          },
        }),
      );
      await new Promise((r) => setTimeout(r, 30));
      window.dispatchEvent(new CustomEvent('autonnel:paypalCreateOrder', { detail: { type: 'paypal' } }));
      await vi.waitFor(() => expect(modalText()).toContain('You have reached the order limit'));
      expect(modalText()).not.toContain('not available');
      const limitEvent = events.find((d) => d.code === 'ORDER_LIMIT_REACHED');
      expect(limitEvent?.reason).toBe('ORDER_LIMIT_REACHED');
    });

    it('shows a custom message verbatim', async () => {
      await boot(submitWith({ error: 'ORDER_LIMIT_REACHED', message: 'Only one per customer', previousOrderUrl: null }));
      await selectProduct();
      window.dispatchEvent(new CustomEvent('autonnel:paypalCreateOrder', { detail: { type: 'paypal' } }));
      await vi.waitFor(() => expect(modalText()).toContain('Only one per customer'));
      expect(modalText()).not.toContain('View my order');
    });

    it('uses the no-link default on submit when there is no previous order', async () => {
      await boot(submitWith({ error: 'ORDER_LIMIT_REACHED', message: 'ORDER_LIMIT_REACHED', previousOrderUrl: null }));
      await selectProduct();
      window.dispatchEvent(new CustomEvent('autonnel:paypalCreateOrder', { detail: { type: 'paypal' } }));
      await vi.waitFor(() => expect(modalText()).toContain('You have reached the order limit for now. Please try again later.'));
      expect(modalText()).not.toContain('previous order');
      expect(modalText()).not.toContain('View my order');
    });

    async function approveRejected(approveBody: unknown) {
      const submits: string[] = [];
      vi.stubGlobal('fetch', vi.fn(async (path: string) => {
        if (path === '/api/checkout/session') return jsonResponse(200, {});
        if (path === '/api/checkout/submit') {
          submits.push(path);
          return jsonResponse(200, { saleRef: `s${submits.length}`, clientHandle: `h${submits.length}` });
        }
        return jsonResponse(200, approveBody);
      }));
      document.body.innerHTML = '<div class="landing-page" data-language="en"></div>';
      await import('./checkout-orchestrator');
      const created: Array<Record<string, unknown>> = [];
      window.addEventListener('autonnel:paypalOrderCreated', (e) => created.push((e as CustomEvent).detail));
      (window as unknown as { Autonnel?: unknown }).Autonnel = { trackingId: 't' };
      await selectProduct();
      window.dispatchEvent(new CustomEvent('autonnel:paypalCreateOrder', { detail: { type: 'paypal' } }));
      await vi.waitFor(() => expect(created).toHaveLength(1));
      document.querySelector('[data-autonnel-order-limit]')?.remove();
      window.dispatchEvent(new CustomEvent('autonnel:paypalApproved', { detail: { type: 'paypal', orderId: 'p1', payerId: 'q' } }));
      return { submits, created };
    }

    it('drops the cached PayPal order after an approve-stage limit denial', async () => {
      const { submits, created } = await approveRejected({ success: false, error: 'ORDER_LIMIT_REACHED', message: 'ORDER_LIMIT_REACHED' });
      await vi.waitFor(() => expect(modalText()).toContain('You have reached the order limit'));
      window.dispatchEvent(new CustomEvent('autonnel:paypalCreateOrder', { detail: { type: 'paypal' } }));
      await vi.waitFor(() => expect(created).toHaveLength(2));
      expect(submits).toHaveLength(2);
      expect(created[1]).toEqual({ orderId: 'h2' });
    });

    it('starts a new PayPal order after a declined payment and says to try another card', async () => {
      const errors: Array<Record<string, unknown>> = [];
      window.addEventListener('autonnel:showPaymentError', (e) => errors.push((e as CustomEvent).detail));
      const { submits, created } = await approveRejected({ success: false, error: 'payment_declined' });
      await vi.waitFor(() => expect(errors).toContainEqual({
        message: 'Payment failed. Please try another card.', reason: 'payment_declined', source: 'paypal',
      }));
      window.dispatchEvent(new CustomEvent('autonnel:paypalCreateOrder', { detail: { type: 'paypal' } }));
      await vi.waitFor(() => expect(created).toHaveLength(2));
      expect(submits).toHaveLength(2);
      expect(created[1]).toEqual({ orderId: 'h2' });
    });

    it('uses the no-link default on approve when there is no previous order', async () => {
      await approveRejected({ success: false, error: 'ORDER_LIMIT_REACHED', message: 'ORDER_LIMIT_REACHED' });
      await vi.waitFor(() => expect(modalText()).toContain('You have reached the order limit for now. Please try again later.'));
      expect(modalText()).not.toContain('View my order');
    });

    it('keeps a custom rule message verbatim on approve without a previous order', async () => {
      await approveRejected({ success: false, error: 'ORDER_LIMIT_REACHED', message: 'Only one per customer' });
      await vi.waitFor(() => expect(modalText()).toContain('Only one per customer'));
      expect(modalText()).not.toContain('try again later');
    });

    it('opens the modal when the PayPal approval is rejected and hides processing', async () => {
      vi.stubGlobal('fetch', vi.fn(async (path: string) => {
        if (path === '/api/checkout/session') return jsonResponse(200, {});
        if (path === '/api/checkout/submit') return jsonResponse(200, { saleRef: 's1', clientHandle: 'h1' });
        return jsonResponse(200, { success: false, error: 'ORDER_LIMIT_REACHED', message: 'ORDER_LIMIT_REACHED', previousOrderUrl: 'https://x/t?orderId=s1' });
      }));
      document.body.innerHTML = '<div class="landing-page" data-language="en"></div>';
      await import('./checkout-orchestrator');
      const events: Array<Record<string, unknown>> = [];
      window.addEventListener('autonnel:showPaymentError', (e) => events.push((e as CustomEvent).detail));
      (window as unknown as { Autonnel?: unknown }).Autonnel = { trackingId: 't' };
      await selectProduct();
      window.dispatchEvent(new CustomEvent('autonnel:paypalCreateOrder', { detail: { type: 'paypal' } }));
      await new Promise((r) => setTimeout(r, 20));
      document.querySelector('[data-autonnel-order-limit]')?.remove();
      window.dispatchEvent(new CustomEvent('autonnel:paypalApproved', { detail: { type: 'paypal', orderId: 'p1', payerId: 'q' } }));
      await vi.waitFor(() => expect(modalText()).toContain('You have reached the order limit'));
      expect(events.some((d) => d.code === 'ORDER_LIMIT_REACHED')).toBe(true);
      const overlay = document.querySelector('[data-autonnel-processing]') as HTMLElement | null;
      expect(overlay === null || overlay.style.display === 'none').toBe(true);
    });
  });
});
