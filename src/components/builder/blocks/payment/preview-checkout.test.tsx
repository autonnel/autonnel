import { describe, it, expect, beforeEach, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { PaymentEntryForm } from '../PaymentEntryForm';
import { PayPalExpressButton } from '../PayPalExpressButton';

const DISABLED = 'Checkout is disabled in preview';

describe('checkout in admin preview', () => {
  let ensureOrder: ReturnType<typeof vi.fn>;
  let createOrder: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    document.body.innerHTML = '';
    ensureOrder = vi.fn();
    createOrder = vi.fn();
    (window as any).Autonnel = { checkout: { ensureOrder } };
    window.addEventListener('autonnel:paypalCreateOrder', createOrder);
    (window as any).__PAYPAL_CLIENT_ID__ = 'client-a1';
  });

  it('shows the domain\'s methods but never starts checkout', async () => {
    window.__PAYMENT_CONFIG__ = {
      previewMode: true,
      paypal: { clientId: 'client-a1' },
      providers: { card: { publishableKey: 'pk_1' }, acme: { redirect: true, provider: 'ACME', label: 'Acme Pay' } },
    } as any;
    render(<PaymentEntryForm />);
    await waitFor(() => expect(screen.getByRole('button', { name: DISABLED })).toBeTruthy());
    expect(screen.getByText(/Acme Pay/)).toBeTruthy();
    const button = screen.getByRole('button', { name: DISABLED }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    fireEvent.click(screen.getByText(/Acme Pay/));
    await waitFor(() => expect(screen.getByRole('button', { name: DISABLED })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: DISABLED }));
    expect(ensureOrder).not.toHaveBeenCalled();
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('replaces the PayPal express button', () => {
    window.__PAYMENT_CONFIG__ = { previewMode: true, paypal: { clientId: 'client-a1' } } as any;
    render(<PayPalExpressButton theme="badges" />);
    expect(screen.getByRole('button', { name: DISABLED })).toBeTruthy();
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('keeps the live pay buttons outside preview', async () => {
    window.__PAYMENT_CONFIG__ = { providers: { acme: { redirect: true, provider: 'ACME', label: 'Acme Pay' } } } as any;
    render(<PaymentEntryForm />);
    await waitFor(() => expect(screen.getAllByRole('button').length).toBeGreaterThan(0));
    expect(screen.queryByText(DISABLED)).toBeNull();
  });
});
