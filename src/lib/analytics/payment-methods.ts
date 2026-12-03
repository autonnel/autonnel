export type PaypalFlow = 'express' | 'form' | 'card';

// The PayPal components dispatch `autonnel:paypalCreateOrder` with these `type` values.
export function paypalFlowOf(type: unknown): PaypalFlow {
  if (type === 'express') return 'express';
  if (type === 'paypal-card') return 'card';
  return 'form';
}

// Key shared by payment clicks and paid sales: `paypal_<flow>` for PayPal buttons, the lower-cased
// provider otherwise. PayPal clicks and sales recorded before flows were tracked stay `paypal`.
export function paymentMethodKey(provider: unknown, flow?: unknown): string | null {
  if (typeof provider !== 'string' || !provider.trim()) return null;
  const slug = provider.trim().toLowerCase();
  if (slug === 'paypal' && (flow === 'express' || flow === 'form' || flow === 'card')) return `paypal_${flow}`;
  return slug;
}

const LABELS: Record<string, string> = {
  paypal_express: 'PayPal Express',
  paypal_form: 'PayPal',
  paypal_card: 'PayPal Card',
  paypal: 'PayPal (any)',
  stripe: 'Card (Stripe)',
  photonpay: 'PhotonPay',
  wp_paypal: 'WP PayPal',
  wp_photonpay: 'WP PhotonPay',
  cod: 'COD',
  offer: 'Offer',
};

export const OTHER_METHOD = 'other';

export function paymentMethodLabel(key: string): string {
  if (key === OTHER_METHOD) return 'Other';
  return LABELS[key] ?? key.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

const ORDER = Object.keys(LABELS);

export function compareMethods(a: string, b: string): number {
  if (a === OTHER_METHOD) return 1;
  if (b === OTHER_METHOD) return -1;
  const ia = ORDER.indexOf(a);
  const ib = ORDER.indexOf(b);
  if (ia !== ib) return (ia < 0 ? ORDER.length : ia) - (ib < 0 ? ORDER.length : ib);
  return a.localeCompare(b);
}
