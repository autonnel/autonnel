import { describe, it, expect, beforeEach, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { PayPalCardForm } from './PayPalCardForm';

function fillForm() {
  for (const [name, value] of [['email', 'a@b.co'], ['firstName', 'Ada'], ['lastName', 'L'], ['phone', '555'], ['address1', '1 Main'], ['city', 'Austin'], ['state', 'TX'], ['country', 'US'], ['postalCode', '73301']]) {
    const el = document.createElement('input');
    el.name = name!;
    el.value = value!;
    document.body.appendChild(el);
  }
}

function fail(source: string, message: string) {
  act(() => { window.dispatchEvent(new CustomEvent('autonnel:showPaymentError', { detail: { source, message } })); });
}

describe('PayPalCardForm', () => {
  const submit = vi.fn(async () => {});

  beforeEach(() => {
    document.body.innerHTML = '';
    submit.mockClear();
    const field = () => ({ render: async () => {} });
    (window as any).paypal = { CardFields: () => ({ isEligible: () => true, NumberField: field, ExpiryField: field, CVVField: field, submit }) };
    (window as any).__CHECKOUT_STATE__ = { customerInfo: { email: 'a@b.co' } };
  });

  it('shows a decline that arrives after approval and lets the buyer submit again', async () => {
    fillForm();
    const onProcessingChange = vi.fn();
    render(<PayPalCardForm borderColor="#000" buttonColor="#000" buttonText="Pay" onProcessingChange={onProcessingChange} />);
    const button = screen.getByRole('button') as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));

    fireEvent.submit(button.closest('form')!);
    await waitFor(() => expect(submit).toHaveBeenCalledOnce());
    expect(onProcessingChange).toHaveBeenLastCalledWith(true);

    fail('paypal', 'wallet error');
    expect(onProcessingChange).toHaveBeenLastCalledWith(true);

    fail('paypal-card', 'Payment failed. Please try another card.');
    expect(screen.getByText('Payment failed. Please try another card.')).toBeTruthy();
    expect(onProcessingChange).toHaveBeenLastCalledWith(false);

    fireEvent.submit(button.closest('form')!);
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
  });
});
