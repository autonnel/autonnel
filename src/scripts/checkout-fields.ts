import type { TranslationKey } from '@/components/builder/translations';
import type { CheckoutState } from './checkout-buyer';

export type CheckoutField = 'email' | 'firstName' | 'lastName' | 'phone' | 'address1' | 'city' | 'state' | 'postalCode';

export const CHECKOUT_FIELD_LABELS: Record<CheckoutField, readonly [label: string, labelKey: TranslationKey]> = {
  email: ['Email', 'validation.fieldEmail'],
  firstName: ['First Name', 'validation.fieldFirstName'],
  lastName: ['Last Name', 'validation.fieldLastName'],
  phone: ['Phone', 'validation.fieldPhone'],
  address1: ['Address', 'validation.fieldAddress'],
  city: ['City', 'validation.fieldCity'],
  state: ['State', 'validation.fieldState'],
  postalCode: ['Postal Code', 'validation.fieldPostalCode'],
};

const FIELD_ORDER = Object.keys(CHECKOUT_FIELD_LABELS) as CheckoutField[];

// Pages without a registering form (custom HTML, older blocks) keep the historical rule.
const LEGACY_REQUIRED: CheckoutField[] = ['email', 'firstName', 'lastName', 'phone', 'address1', 'city', 'postalCode'];

// The order API rejects a buyer without a contact handle or a street line, so these are never optional.
const ALWAYS_REQUIRED: CheckoutField[] = ['email', 'address1'];

declare global {
  interface Window {
    __CHECKOUT_REQUIRED_FIELDS__?: Record<string, CheckoutField[]>;
  }
}

export function registerRequiredFields(owner: string, fields: CheckoutField[]): () => void {
  const registry = (window.__CHECKOUT_REQUIRED_FIELDS__ ??= {});
  registry[owner] = fields;
  return () => {
    delete registry[owner];
  };
}

export function requiredCheckoutFields(): CheckoutField[] {
  const registered = Object.values(window.__CHECKOUT_REQUIRED_FIELDS__ ?? {});
  if (registered.length === 0) return LEGACY_REQUIRED;
  const required = new Set<CheckoutField>([...ALWAYS_REQUIRED, ...registered.flat()]);
  return FIELD_ORDER.filter((field) => required.has(field));
}

export function getFormValue(name: string): string {
  const el = document.querySelector(`[name="${name}"]`) as HTMLInputElement | HTMLSelectElement | null;
  return el ? (el.value || '').trim() : '';
}

function stateValue(state: CheckoutState | undefined, field: CheckoutField): string {
  const source: Record<string, unknown> | null | undefined =
    field === 'email' || field === 'firstName' || field === 'lastName' || field === 'phone'
      ? (state?.customerInfo as Record<string, unknown> | null | undefined)
      : (state?.shippingAddress as Record<string, unknown> | null | undefined);
  const value = source?.[field];
  return typeof value === 'string' ? value.trim() : '';
}

// A rendered input is authoritative; checkout state only fills in for fields not on the page.
export function missingCheckoutFields(): CheckoutField[] {
  const state = window.__CHECKOUT_STATE__;
  return requiredCheckoutFields().filter((field) =>
    document.querySelector(`[name="${field}"]`) ? !getFormValue(field) : !stateValue(state, field),
  );
}

export function missingFieldLabels(fields: CheckoutField[]): string[] {
  return fields.map((field) => CHECKOUT_FIELD_LABELS[field][0]);
}

export function publishCheckoutFormData(): void {
  const email = getFormValue('email');
  const address1 = getFormValue('address1');
  if (!email && !address1) return;
  window.dispatchEvent(new CustomEvent('autonnel:checkoutSubmit', {
    detail: {
      email,
      firstName: getFormValue('firstName'),
      lastName: getFormValue('lastName'),
      phone: getFormValue('phone'),
      address1,
      address2: getFormValue('address2'),
      city: getFormValue('city'),
      state: getFormValue('state'),
      postalCode: getFormValue('postalCode'),
      country: getFormValue('country') || 'US',
    },
  }));
}
