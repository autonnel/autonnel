import { describe, it, expect, afterEach } from 'vitest';
import { registerPaymentProvider, unregisterPaymentProvider, getPaymentDisplayByProvider } from './registry';

describe('getPaymentDisplayByProvider', () => {
  afterEach(() => unregisterPaymentProvider('COD'));

  it('returns the registered display for a db provider', () => {
    const display = { label: 'Cash on delivery', badgeClass: 'bg-amber-100' };
    registerPaymentProvider({
      paymentMethod: 'cod',
      dbProvider: 'COD',
      eventTypes: { clickEvents: [], successEvents: [], errorEvent: 'COD_ERROR' },
      display,
      displayName: 'Cash on Delivery',
      formFields: [],
      details: {},
      statsColumns: [],
    });
    expect(getPaymentDisplayByProvider('COD')).toEqual(display);
    expect(getPaymentDisplayByProvider('cod')).toEqual(display);
  });

  it('returns null for null and unknown providers', () => {
    expect(getPaymentDisplayByProvider(null)).toBeNull();
    expect(getPaymentDisplayByProvider('NOPE')).toBeNull();
  });
});

describe('getOrderPaymentDisplay', () => {
  it('names the PayPal button when the order recorded it', async () => {
    await import('./providers');
    const { getOrderPaymentDisplay } = await import('./registry');
    expect(getOrderPaymentDisplay('PAYPAL', 'card')?.label).toBe('PayPal Card');
    expect(getOrderPaymentDisplay('PAYPAL', 'express')?.label).toBe('PayPal Express');
    expect(getOrderPaymentDisplay('PAYPAL', null)?.label).toBe('PayPal');
    expect(getOrderPaymentDisplay('STRIPE', 'card')?.label).not.toContain('PayPal');
    expect(getOrderPaymentDisplay(null, 'card')).toBeNull();
  });
});
