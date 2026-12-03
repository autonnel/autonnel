import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render, fireEvent, act } from '@testing-library/react';
import { PlacesAddressInput } from './PlacesAddressInput';

const SUGGESTION = { placeId: 'p1', mainText: '1600 Amphitheatre Pkwy', secondaryText: 'Mountain View, CA' };
const places = (available: boolean) => ({ available, suggestions: available ? [SUGGESTION] : [], query: vi.fn(), select: vi.fn(), clear: vi.fn() });
const FILLED = { address1: '1600 Amphitheatre Parkway', city: 'Mountain View', state: 'CA', postalCode: '94043' };

function mount(p: ReturnType<typeof places>, onFill = vi.fn()) {
  const view = render(<PlacesAddressInput places={p} value="" country="US" borderColor="#ccc" onChange={() => {}} onFill={onFill} inputProps={{ name: 'address1' }} />);
  return { ...view, input: view.container.querySelector('input')!, onFill };
}

describe('PlacesAddressInput', () => {
  it('queries while the library is still loading', () => {
    const loading = places(false);
    const { container } = render(
      <PlacesAddressInput places={loading} value="" country="DE" borderColor="#ccc" onChange={() => {}} onFill={() => {}} inputProps={{ name: 'address1' }} />,
    );
    fireEvent.change(container.querySelector('input')!, { target: { value: 'Unter den Linden 77' } });
    expect(loading.query).toHaveBeenCalledWith('Unter den Linden 77');
  });

  it('drops a late fill when the buyer typed after picking', async () => {
    const p = places(true);
    let resolve!: (v: unknown) => void;
    p.select.mockReturnValue(new Promise((r) => (resolve = r)));
    const { container, input, onFill } = mount(p);
    fireEvent.change(input, { target: { value: '1600 Amph' } });
    fireEvent.mouseDown(container.querySelector('[role="option"]')!);
    fireEvent.change(input, { target: { value: '1600 Amphitheatre Pkwy Apt' } });
    await act(async () => resolve(FILLED));
    expect(onFill).not.toHaveBeenCalled();
  });

  it('fills when nothing changed after picking', async () => {
    const p = places(true);
    p.select.mockResolvedValue(FILLED);
    const { container, input, onFill } = mount(p);
    fireEvent.change(input, { target: { value: '1600 Amph' } });
    await act(async () => {
      fireEvent.mouseDown(container.querySelector('[role="option"]')!);
    });
    expect(onFill).toHaveBeenCalledWith(FILLED, SUGGESTION);
  });

  it('enter on a closed list does nothing', () => {
    const p = places(true);
    const { input } = mount(p);
    fireEvent.change(input, { target: { value: '1600 Amph' } });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.blur(input);
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    input.dispatchEvent(enter);
    expect(p.select).not.toHaveBeenCalled();
    expect(enter.defaultPrevented).toBe(false);
  });
});
