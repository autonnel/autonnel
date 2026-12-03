import { describe, expect, it } from 'vitest';
import { compareMethods, paymentMethodKey, paymentMethodLabel, paypalFlowOf } from './payment-methods';

describe('payment methods', () => {
  it('maps PayPal button types to flows', () => {
    expect(paypalFlowOf('express')).toBe('express');
    expect(paypalFlowOf('paypal-card')).toBe('card');
    expect(paypalFlowOf('form')).toBe('form');
    expect(paypalFlowOf(undefined)).toBe('form');
  });

  it('keys PayPal by flow and other providers by slug', () => {
    expect(paymentMethodKey('PAYPAL', 'express')).toBe('paypal_express');
    expect(paymentMethodKey('paypal', null)).toBe('paypal');
    expect(paymentMethodKey('STRIPE', 'express')).toBe('stripe');
    expect(paymentMethodKey('WP_PHOTONPAY')).toBe('wp_photonpay');
    expect(paymentMethodKey('', 'form')).toBeNull();
    expect(paymentMethodKey(null)).toBeNull();
  });

  it('labels known and unknown methods', () => {
    expect(paymentMethodLabel('paypal_express')).toBe('PayPal Express');
    expect(paymentMethodLabel('other')).toBe('Other');
    expect(paymentMethodLabel('acme_pay')).toBe('Acme Pay');
  });

  it('orders known methods first and other last', () => {
    expect(['other', 'zeta', 'stripe', 'paypal_express'].sort(compareMethods)).toEqual(['paypal_express', 'stripe', 'zeta', 'other']);
  });
});
