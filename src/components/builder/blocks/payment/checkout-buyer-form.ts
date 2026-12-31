import { buyerFromState, readAddressFromForm, readCustomerFromForm, type BuyerBody } from '@/scripts/checkout-buyer';
import {
  missingCheckoutFields,
  missingFieldLabels,
  publishCheckoutFormData,
  type CheckoutField,
} from '@/scripts/checkout-fields';
import { isTranslationKey, t } from '../../translations';
import type { PaymentConfig } from './types';

export type { BuyerBody };

export type CollectedBuyer =
  | { ok: true; buyer: BuyerBody & { email: string } }
  | { ok: false; error: string; missing: string[]; fields: CheckoutField[] };

export interface RedirectProviderOption {
  method: string;
  provider: string;
  label: string;
  icon?: string;
  buttonText?: string;
  express?: boolean;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Form inputs win; checkout state covers fields collected outside this page's inputs.
export function collectCheckoutBuyer(lang: string = 'en'): CollectedBuyer {
  publishCheckoutFormData();
  const fields = missingCheckoutFields();
  if (fields.length > 0) {
    return { ok: false, error: t(lang, 'validation.fillShippingFields'), missing: missingFieldLabels(fields), fields };
  }
  const state = window.__CHECKOUT_STATE__;
  const customerInfo = readCustomerFromForm() ?? state?.customerInfo ?? null;
  const shippingAddress = readAddressFromForm() ?? state?.shippingAddress ?? null;
  const email = customerInfo?.email ?? '';
  if (!EMAIL.test(email)) return { ok: false, error: t(lang, 'validation.invalidEmail'), missing: [], fields: [] };
  return { ok: true, buyer: { ...buyerFromState({ customerInfo, shippingAddress, currentOrderId: null }), email } };
}

// Plugins send labelKey / buttonTextKey (core translation keys) next to their English label so the
// option reads in the page language; an operator-set buttonText still wins over the key.
export function redirectProviders(cfg: PaymentConfig | undefined, lang: string = 'en'): RedirectProviderOption[] {
  return Object.entries(cfg?.providers ?? {}).flatMap(([method, value]) => {
    if (!value || value.redirect !== true || typeof value.provider !== 'string') return [];
    const option: RedirectProviderOption = {
      method,
      provider: value.provider,
      label: isTranslationKey(value.labelKey)
        ? t(lang, value.labelKey)
        : typeof value.label === 'string' ? value.label : value.provider,
    };
    if (typeof value.icon === 'string') option.icon = value.icon;
    if (value.express === true) option.express = true;
    if (typeof value.buttonText === 'string') option.buttonText = value.buttonText;
    else if (isTranslationKey(value.buttonTextKey)) option.buttonText = t(lang, value.buttonTextKey);
    return [option];
  });
}
