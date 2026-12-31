import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { PayPalExpressButton } from '../PayPalExpressButton';

const WP = { redirect: true, provider: 'WP_PAYPAL', label: 'PayPal', express: true };

function stubLocation() {
  const original = window.location;
  Object.defineProperty(window, 'location', { configurable: true, value: { href: 'http://localhost/', search: '', pathname: '/', hash: '', reload: vi.fn() } });
  return () => Object.defineProperty(window, 'location', { configurable: true, value: original });
}

describe('PayPal express through a redirect provider', () => {
  let ensureOrder: ReturnType<typeof vi.fn>;
  let clicks: string[];

  beforeEach(() => {
    document.body.innerHTML = '';
    (window as any).__PAYPAL_CLIENT_ID__ = '';
    ensureOrder = vi.fn().mockResolvedValue({ orderId: 'sale-1', clientHandle: 'https://wp.example/cart/?ap_pay=1' });
    (window as any).Autonnel = { checkout: { ensureOrder } };
    clicks = [];
  });

  beforeAll(() => {
    window.addEventListener('autonnel:paymentButtonClick', (e) => clicks.push((e as CustomEvent).detail.provider));
  });

  it('renders nothing without a PayPal client id or an express provider', () => {
    window.__PAYMENT_CONFIG__ = { providers: { acme: { redirect: true, provider: 'ACME', label: 'Acme' } } } as any;
    const { container } = render(<PayPalExpressButton theme="badges" />);
    expect(container.innerHTML).toBe('');
  });

  it('starts an express order without buyer details and leaves for the hosted page', async () => {
    window.__PAYMENT_CONFIG__ = { paypal: null, providers: { wp_paypal: WP } } as any;
    const restore = stubLocation();
    render(<PayPalExpressButton theme="badges" />);
    fireEvent.click(screen.getByRole('button', { name: /PayPal/ }));
    await waitFor(() => expect(window.location.href).toBe('https://wp.example/cart/?ap_pay=1'));
    expect(ensureOrder).toHaveBeenCalledWith(undefined, 'WP_PAYPAL', 'express');
    expect(clicks).toEqual(['wp_paypal']);
    restore();
  });

  it('shows an error and stays put when the order cannot start', async () => {
    window.__PAYMENT_CONFIG__ = { providers: { wp_paypal: WP } } as any;
    ensureOrder.mockResolvedValue(null);
    const restore = stubLocation();
    render(<PayPalExpressButton theme="cards" />);
    fireEvent.click(screen.getByRole('button', { name: /PayPal/ }));
    await screen.findByText(/Could not start your payment/);
    expect(window.location.href).toBe('http://localhost/');
    expect((screen.getByRole('button', { name: /PayPal/ }) as HTMLButtonElement).disabled).toBe(false);
    restore();
  });

  it('keeps the PayPal SDK button when a direct PayPal account is bound too', () => {
    (window as any).__PAYPAL_CLIENT_ID__ = 'client-a1';
    window.__PAYMENT_CONFIG__ = { paypal: { clientId: 'client-a1' }, providers: { wp_paypal: WP } } as any;
    render(<PayPalExpressButton theme="badges" />);
    expect(screen.queryByRole('button', { name: /PayPal/ })).toBeNull();
    expect(screen.getByText(/Loading PayPal/)).toBeTruthy();
  });
});
