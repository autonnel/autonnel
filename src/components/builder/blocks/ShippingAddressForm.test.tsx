import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, fireEvent, act } from '@testing-library/react';

const hook = vi.hoisted(() => ({
  available: true,
  suggestions: [] as Array<{ placeId: string; mainText: string; secondaryText: string }>,
  query: vi.fn(),
  clear: vi.fn(),
  select: vi.fn(),
  calls: [] as Array<{ country: string; enabled: boolean; apiKey?: string }>,
}));

vi.mock('./places-autocomplete', async (orig) => ({
  ...(await orig<typeof import('./places-autocomplete')>()),
  usePlacesAutocomplete: (opts: { country: string; enabled: boolean; apiKey?: string }) => {
    hook.calls.push(opts);
    return { ...hook, available: hook.available && opts.enabled };
  },
}));

vi.mock('@/lib/api/client', () => ({ apiCall: vi.fn(async () => ({ country: null })) }));

import { ShippingAddressForm } from './ShippingAddressForm';

const US = { address1: '1600 Amphitheatre Parkway', city: 'Mountain View', state: 'CA', postalCode: '94043' };
const all = (c: HTMLElement, name: string) => Array.from(c.querySelectorAll(`[name="${name}"]`)) as HTMLInputElement[];

async function pick(input: HTMLInputElement, c: HTMLElement) {
  fireEvent.change(input, { target: { value: '1600 Amph' } });
  const option = c.querySelector('[role="option"]') as HTMLElement;
  expect(option).not.toBeNull();
  await act(async () => {
    fireEvent.mouseDown(option);
  });
}

describe('ShippingAddressForm autocomplete', () => {
  beforeEach(() => {
    hook.available = true;
    hook.suggestions = [{ placeId: 'p1', mainText: '1600 Amphitheatre Pkwy', secondaryText: 'Mountain View, CA' }];
    hook.query.mockReset();
    hook.select.mockReset().mockResolvedValue(US);
    (window as any).__GOOGLE_MAPS_API_KEY__ = 'k';
  });
  afterEach(() => {
    delete (window as any).__GOOGLE_MAPS_API_KEY__;
  });

  it('shows the search box when only the window key is set', () => {
    const { container } = render(<ShippingAddressForm />);
    expect(all(container, 'addressSearch')).toHaveLength(1);
    expect(hook.calls).toContainEqual({ country: 'US', enabled: true, apiKey: '' });
    expect(hook.calls.filter((o) => o.enabled)).toHaveLength(1);
  });

  it('always keeps the detailed fields next to the search box', () => {
    const { container } = render(<ShippingAddressForm />);
    expect(all(container, 'addressSearch')).toHaveLength(1);
    expect(all(container, 'address1')).toHaveLength(1);
    expect(all(container, 'country')).toHaveLength(1);
  });

  it('on-focus hides the detailed fields until a pick', () => {
    const { container } = render(<ShippingAddressForm addressDisclosure="on-focus" />);
    expect(all(container, 'addressSearch')).toHaveLength(1);
    expect(all(container, 'address1')).toHaveLength(0);
  });

  it('on-focus reveals and focuses the first missing field on validation error', async () => {
    vi.useFakeTimers();
    const { container } = render(<ShippingAddressForm addressDisclosure="on-focus" />);
    act(() => {
      window.dispatchEvent(new CustomEvent('autonnel:formValidationError', { detail: { fields: ['address1'] } }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    vi.useRealTimers();
    expect(all(container, 'address1')).toHaveLength(1);
    expect((document.activeElement as HTMLInputElement | null)?.name).toBe('address1');
  });

  it('places is disabled inside the editor', () => {
    hook.calls.length = 0;
    render(<ShippingAddressForm {...({ puck: { isEditing: true } } as any)} />);
    expect(hook.calls.filter((o) => o.enabled)).toHaveLength(0);
  });

  it('fills the address, opens the detailed fields and dispatches it', async () => {
    const events: any[] = [];
    const listener = (e: Event) => events.push((e as CustomEvent).detail);
    window.addEventListener('autonnel:addressChange', listener);
    const { container } = render(<ShippingAddressForm />);
    await pick(all(container, 'addressSearch')[0], container);
    window.removeEventListener('autonnel:addressChange', listener);
    expect(hook.query).toHaveBeenCalledWith('1600 Amph');
    expect(all(container, 'address1')[0].value).toBe('1600 Amphitheatre Parkway');
    expect(all(container, 'city')[0].value).toBe('Mountain View');
    expect(all(container, 'state')[0].value).toBe('CA');
    expect(all(container, 'postalCode')[0].value).toBe('94043');
    expect(all(container, 'country')[0].value).toBe('US');
    expect(events.at(-1).formData).toMatchObject(US);
  });

  it('without autocomplete shows the detailed fields and no search box', () => {
    const { container } = render(<ShippingAddressForm useGoogleAutocomplete={false} />);
    expect(all(container, 'addressSearch')).toHaveLength(0);
    expect(all(container, 'address1')).toHaveLength(1);
  });

  it('places unavailable with a key still shows the detailed fields', () => {
    hook.available = false;
    const { container } = render(<ShippingAddressForm />);
    expect(all(container, 'addressSearch')).toHaveLength(0);
    expect(all(container, 'address1')).toHaveLength(1);
  });

  it('billing block fills billing, not shipping', async () => {
    const events: any[] = [];
    const listener = (e: Event) => events.push((e as CustomEvent).detail);
    window.addEventListener('autonnel:addressChange', listener);
    const { container } = render(<ShippingAddressForm type="both" />);
    fireEvent.click(container.querySelector('input[type="checkbox"]') as HTMLInputElement);
    const searches = all(container, 'addressSearch');
    expect(searches).toHaveLength(2);
    await pick(searches[1], container);
    window.removeEventListener('autonnel:addressChange', listener);
    const last = events.at(-1);
    expect(last.billingData).toMatchObject(US);
    expect(last.formData.address1).toBe('');
  });
});
