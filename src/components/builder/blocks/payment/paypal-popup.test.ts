import { describe, it, expect } from 'vitest';
import { isPayPalPopupClosed } from './paypal-popup';

describe('isPayPalPopupClosed', () => {
  it('matches the SDK popup close errors', () => {
    expect(isPayPalPopupClosed(new Error('Detected popup close'))).toBe(true);
    expect(isPayPalPopupClosed(new Error('Window closed'))).toBe(true);
    expect(isPayPalPopupClosed({ message: 'Window is closed' })).toBe(true);
    expect(isPayPalPopupClosed('Detected popup close')).toBe(true);
  });

  it('leaves real failures alone', () => {
    expect(isPayPalPopupClosed(new Error('Failed to create order'))).toBe(false);
    expect(isPayPalPopupClosed(new Error('Timeout creating order'))).toBe(false);
    expect(isPayPalPopupClosed(new Error('INSTRUMENT_DECLINED'))).toBe(false);
    expect(isPayPalPopupClosed(null)).toBe(false);
    expect(isPayPalPopupClosed(undefined)).toBe(false);
  });
});
