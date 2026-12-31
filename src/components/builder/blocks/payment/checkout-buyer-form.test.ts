import { describe, it, expect, beforeEach } from 'vitest';
import { collectCheckoutBuyer, redirectProviders } from './checkout-buyer-form';
import { registerRequiredFields } from '@/scripts/checkout-fields';

function field(name: string, value: string) {
  const el = document.createElement('input');
  el.name = name;
  el.value = value;
  document.body.appendChild(el);
}

describe('collectCheckoutBuyer', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    (window as any).__CHECKOUT_STATE__ = undefined;
    window.__CHECKOUT_REQUIRED_FIELDS__ = undefined;
  });

  it('reports missing required fields', () => {
    field('email', 'a@b.co');
    const r = collectCheckoutBuyer();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.missing).toContain('First Name');
  });

  it('rejects an invalid email', () => {
    for (const [k, v] of [['email', 'nope'], ['firstName', 'A'], ['lastName', 'B'], ['phone', '1'], ['address1', 'x'], ['city', 'c'], ['postalCode', 'p']]) field(k!, v!);
    const r = collectCheckoutBuyer();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/valid email/);
  });

  it('builds the buyer from the form', () => {
    for (const [k, v] of [['email', 'a@b.co'], ['firstName', 'Ada'], ['lastName', 'L'], ['phone', '555'], ['address1', '1 Main'], ['city', 'Austin'], ['postalCode', '73301'], ['country', 'US'], ['state', 'TX']]) field(k!, v!);
    const r = collectCheckoutBuyer();
    expect(r).toEqual({ ok: true, buyer: { fullName: 'Ada L', email: 'a@b.co', phone: '555', address: { line1: '1 Main', line2: undefined, city: 'Austin', region: 'TX', countryCode: 'US', postalCode: '73301' } } });
  });

  it('builds the buyer from checkout state when it is present and the DOM is empty', () => {
    (window as any).__CHECKOUT_STATE__ = {
      customerInfo: { email: 'a@b.co', firstName: 'Ada', lastName: 'L', phone: '555' },
      shippingAddress: { address1: '1 Main', address2: 'Apt 2', city: 'Austin', state: 'TX', postalCode: '73301', country: '' },
      currentOrderId: null,
    };
    expect(collectCheckoutBuyer()).toEqual({ ok: true, buyer: { fullName: 'Ada L', email: 'a@b.co', phone: '555', address: { line1: '1 Main', line2: 'Apt 2', city: 'Austin', region: 'TX', countryCode: 'US', postalCode: '73301' } } });
  });
});

describe('collectCheckoutBuyer with form-declared requirements', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    (window as any).__CHECKOUT_STATE__ = undefined;
    window.__CHECKOUT_REQUIRED_FIELDS__ = undefined;
  });

  it('accepts a buyer without optional name, phone, city and postal code', () => {
    registerRequiredFields('contact', ['email']);
    registerRequiredFields('address', ['address1']);
    for (const [k, v] of [['email', 'a@b.co'], ['firstName', ''], ['phone', ''], ['address1', '1 Main'], ['city', ''], ['postalCode', ''], ['country', 'DE']]) field(k!, v!);
    expect(collectCheckoutBuyer()).toEqual({ ok: true, buyer: { fullName: undefined, email: 'a@b.co', phone: undefined, address: { line1: '1 Main', line2: undefined, city: '', region: undefined, countryCode: 'DE', postalCode: '' } } });
  });

  it('enforces fields a form marks required, plus email and street', () => {
    registerRequiredFields('address', ['address1', 'state']);
    for (const [k, v] of [['email', ''], ['address1', ''], ['state', '']]) field(k!, v!);
    const r = collectCheckoutBuyer();
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.fields).toEqual(['email', 'address1', 'state']);
      expect(r.missing).toEqual(['Email', 'Address', 'State']);
    }
  });

  it('stops requiring fields once the declaring form unmounts', () => {
    const unregister = registerRequiredFields('contact', ['email', 'phone']);
    registerRequiredFields('address', ['address1']);
    for (const [k, v] of [['email', 'a@b.co'], ['phone', ''], ['address1', '1 Main']]) field(k!, v!);
    expect(collectCheckoutBuyer().ok).toBe(false);
    unregister();
    expect(collectCheckoutBuyer().ok).toBe(true);
  });

  it('does not let stale state satisfy a rendered empty input', () => {
    registerRequiredFields('contact', ['email', 'phone']);
    registerRequiredFields('address', ['address1']);
    (window as any).__CHECKOUT_STATE__ = {
      customerInfo: { email: 'a@b.co', firstName: '', lastName: '', phone: '555' },
      shippingAddress: { address1: '1 Main', city: '', postalCode: '', country: 'US' },
      currentOrderId: null,
    };
    field('phone', '');
    const r = collectCheckoutBuyer();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.fields).toEqual(['phone']);
  });
});

describe('redirectProviders', () => {
  it('lists only redirect-style providers', () => {
    expect(redirectProviders({ providers: { card: { publishableKey: 'pk' }, acme: { redirect: true, provider: 'ACME', label: 'Card' } } })).toEqual([{ method: 'acme', provider: 'ACME', label: 'Card' }]);
    expect(redirectProviders(undefined)).toEqual([]);
  });
  it('passes icon and buttonText through from public config', () => {
    expect(redirectProviders({ providers: { cod: { redirect: true, provider: 'COD', label: 'Cash on Delivery', icon: '💵', buttonText: 'Place order' } } } as any))
      .toEqual([{ method: 'cod', provider: 'COD', label: 'Cash on Delivery', icon: '💵', buttonText: 'Place order' }]);
  });
  it('translates labelKey / buttonTextKey into the page language', () => {
    const cfg = { providers: { cod: { redirect: true, provider: 'cod', label: 'Cash on Delivery', labelKey: 'cod.label', buttonTextKey: 'cod.placeOrder' } } } as any;
    expect(redirectProviders(cfg, 'pl')[0]).toMatchObject({ label: 'Płatność przy odbiorze', buttonText: 'Zamawiam, płacę przy odbiorze' });
    expect(redirectProviders(cfg)[0]).toMatchObject({ label: 'Cash on Delivery', buttonText: 'Place order, pay on delivery' });
  });
  it('keeps an operator-set buttonText over the translated default and ignores unknown keys', () => {
    const cfg = { providers: { cod: { redirect: true, provider: 'cod', label: 'COD', labelKey: 'nope.key', buttonText: 'Kup teraz', buttonTextKey: 'cod.placeOrder' } } } as any;
    expect(redirectProviders(cfg, 'pl')[0]).toMatchObject({ label: 'COD', buttonText: 'Kup teraz' });
  });
  it('marks providers that offer an express button', () => {
    const cfg = { providers: { wp: { redirect: true, provider: 'WP', label: 'PayPal', express: true }, x: { redirect: true, provider: 'X', express: 'yes' } } } as any;
    expect(redirectProviders(cfg).map((o) => o.express)).toEqual([true, undefined]);
  });
  it('drops non-string icon', () => {
    expect(redirectProviders({ providers: { x: { redirect: true, provider: 'X', icon: 1 } } } as any)[0].icon).toBeUndefined();
  });
});
