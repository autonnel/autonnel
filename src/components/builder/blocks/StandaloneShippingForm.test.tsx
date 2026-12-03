import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, fireEvent, act } from '@testing-library/react';

const hook = vi.hoisted(() => ({
  calls: [] as Array<{ enabled: boolean }>,
  available: true,
  suggestions: [] as Array<{ placeId: string; mainText: string; secondaryText: string }>,
  query: vi.fn(),
  clear: vi.fn(),
  select: vi.fn(),
}));

vi.mock('./places-autocomplete', async (orig) => ({
  ...(await orig<typeof import('./places-autocomplete')>()),
  usePlacesAutocomplete: (opts: { enabled: boolean }) => {
    hook.calls.push(opts);
    return hook;
  },
}));

import { StandaloneShippingForm } from './StandaloneShippingForm';

const US = { address1: '1600 Amphitheatre Parkway', city: 'Mountain View', state: 'CA', postalCode: '94043' };
const field = (c: HTMLElement, name: string) => c.querySelector(`[name="${name}"]`) as HTMLInputElement;

async function typeAndPick(c: HTMLElement) {
  fireEvent.change(field(c, 'address1'), { target: { value: '1600 Amph' } });
  const option = c.querySelector('[role="option"]') as HTMLElement;
  expect(option).not.toBeNull();
  await act(async () => {
    fireEvent.mouseDown(option);
  });
}

describe('StandaloneShippingForm autocomplete', () => {
  beforeEach(() => {
    hook.available = true;
    hook.suggestions = [{ placeId: 'p1', mainText: '1600 Amphitheatre Pkwy', secondaryText: 'Mountain View, CA' }];
    hook.query.mockReset();
    hook.select.mockReset().mockResolvedValue(US);
  });

  it('fills street, city, state and postal code from the picked suggestion', async () => {
    const { container } = render(<StandaloneShippingForm />);
    fireEvent.change(field(container, 'address2'), { target: { value: 'Unit 7' } });
    await typeAndPick(container);
    expect(hook.query).toHaveBeenCalledWith('1600 Amph');
    expect(hook.select).toHaveBeenCalledWith(hook.suggestions[0]);
    expect(field(container, 'address1').value).toBe('1600 Amphitheatre Parkway');
    expect(field(container, 'city').value).toBe('Mountain View');
    expect(field(container, 'state').value).toBe('CA');
    expect(field(container, 'postalCode').value).toBe('94043');
    expect(field(container, 'address2').value).toBe('Unit 7');
    expect(field(container, 'country').value).toBe('US');
  });

  it('dispatches the filled shipping address', async () => {
    const events: any[] = [];
    const listener = (e: Event) => events.push((e as CustomEvent).detail);
    window.addEventListener('autonnel:standaloneAddressChange', listener);
    const { container } = render(<StandaloneShippingForm />);
    await typeAndPick(container);
    window.removeEventListener('autonnel:standaloneAddressChange', listener);
    expect(events.at(-1).shipping).toMatchObject(US);
  });

  it('po box after fill', async () => {
    hook.select.mockResolvedValue({ ...US, address1: 'PO Box 12' });
    const { container } = render(<StandaloneShippingForm />);
    await typeAndPick(container);
    expect(field(container, 'address1').style.borderColor).toBe('#ef4444');
  });

  it('places is disabled inside the editor', () => {
    hook.calls.length = 0;
    render(<StandaloneShippingForm {...({ puck: { isEditing: true } } as any)} />);
    expect(hook.calls.length).toBeGreaterThan(0);
    expect(hook.calls.filter((o) => o.enabled)).toHaveLength(0);
  });

  it('without places no list renders and typing works', () => {
    hook.available = false;
    hook.suggestions = [];
    const { container } = render(<StandaloneShippingForm />);
    fireEvent.change(field(container, 'address1'), { target: { value: '12 Main St' } });
    expect(container.querySelector('[role="listbox"]')).toBeNull();
    expect(field(container, 'address1').value).toBe('12 Main St');
  });
});
