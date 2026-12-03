import { describe, expect, it } from 'vitest';
import { translateCheckoutMessage } from './checkout-messages';
import { t } from './translations';

describe('translateCheckoutMessage COD codes', () => {
  it('translates COD error codes', () => {
    expect(translateCheckoutMessage('en', 'COD_ADDRESS_IMPRECISE')).toBe(t('en', 'cod.addressImprecise'));
    expect(translateCheckoutMessage('en', 'COD_ADDRESS_CHECK_UNAVAILABLE')).toBe(t('en', 'cod.checkUnavailable'));
    expect(translateCheckoutMessage('de', 'COD_POSTAL_MISMATCH')).toBe(t('de', 'cod.postalMismatch'));
    expect(translateCheckoutMessage('fr', 'COD_ADDRESS_NOT_FOUND')).toBe(t('fr', 'cod.addressNotFound'));
    expect(translateCheckoutMessage('es', 'COD_COUNTRY_MISMATCH')).toBe(t('es', 'cod.countryMismatch'));
  });
});

describe('translateCheckoutMessage payment intent codes', () => {
  it('never shows raw intent error codes', () => {
    expect(translateCheckoutMessage('pl', 'invalid_session')).toBe(t('pl', 'payment.couldNotStart'));
    expect(translateCheckoutMessage('ro', 'invalid_request')).toBe(t('ro', 'payment.couldNotStart'));
    expect(translateCheckoutMessage('en', 'empty_cart')).toBe(t('en', 'checkout.chooseProduct'));
    expect(translateCheckoutMessage('de', 'intent_canceled')).toBe(t('de', 'payment.failedTryAgain'));
    expect(translateCheckoutMessage('en', 'intent_failed')).toBe(t('en', 'payment.failedTryAgain'));
  });

  it('has a no-link order limit text in every checkout language', () => {
    const langs = ['en', 'de', 'fr', 'es', 'pl', 'ro'];
    const texts = langs.map((l) => t(l, 'orderLimit.reachedNoOrder'));
    expect(texts[0]).toBe('You have reached the order limit for now. Please try again later.');
    expect(new Set(texts).size).toBe(langs.length);
    for (const [i, l] of langs.entries()) expect(texts[i]).not.toBe(t(l, 'orderLimit.reached'));
  });
});
