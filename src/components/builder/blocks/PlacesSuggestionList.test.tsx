import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, renderHook, act } from '@testing-library/react';
import { PlacesSuggestionList, usePlacesKeyboard } from './PlacesSuggestionList';

const suggestions = [
  { placeId: 'a', mainText: '1600 Amphitheatre Pkwy', secondaryText: 'Mountain View, CA' },
  { placeId: 'b', mainText: '1601 Amphitheatre Pkwy', secondaryText: 'Mountain View, CA' },
];

describe('PlacesSuggestionList', () => {
  it('renders main and secondary text as options', () => {
    render(<PlacesSuggestionList suggestions={suggestions} open activeIndex={1} borderColor="#ccc" onSelect={() => {}} />);
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(2);
    expect(options[0].textContent).toContain('1600 Amphitheatre Pkwy');
    expect(options[0].textContent).toContain('Mountain View, CA');
    expect(options[1].getAttribute('aria-selected')).toBe('true');
    expect(options[0].getAttribute('aria-selected')).toBe('false');
  });

  it('renders nothing when closed or empty', () => {
    const { container, rerender } = render(
      <PlacesSuggestionList suggestions={suggestions} open={false} activeIndex={-1} borderColor="#ccc" onSelect={() => {}} />,
    );
    expect(container.innerHTML).toBe('');
    rerender(<PlacesSuggestionList suggestions={[]} open activeIndex={-1} borderColor="#ccc" onSelect={() => {}} />);
    expect(container.innerHTML).toBe('');
  });

  it('selects on mousedown and prevents input blur', () => {
    const onSelect = vi.fn();
    render(<PlacesSuggestionList suggestions={suggestions} open activeIndex={-1} borderColor="#ccc" onSelect={onSelect} />);
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    screen.getAllByRole('option')[1].dispatchEvent(event);
    expect(onSelect).toHaveBeenCalledWith(suggestions[1]);
    expect(event.defaultPrevented).toBe(true);
  });
});

function keyEvent(key: string) {
  return { key, preventDefault: vi.fn() } as unknown as React.KeyboardEvent<HTMLInputElement> & { preventDefault: ReturnType<typeof vi.fn> };
}

describe('usePlacesKeyboard', () => {
  it('enter selects without submitting', () => {
    const onPick = vi.fn();
    const { result } = renderHook(() => usePlacesKeyboard(2, onPick, () => {}));
    act(() => result.current.onKeyDown(keyEvent('ArrowDown')));
    act(() => result.current.onKeyDown(keyEvent('ArrowDown')));
    const enter = keyEvent('Enter');
    act(() => result.current.onKeyDown(enter));
    expect(onPick).toHaveBeenCalledWith(1);
    expect(enter.preventDefault).toHaveBeenCalled();
  });

  it('enter with nothing highlighted does not prevent submit', () => {
    const onPick = vi.fn();
    const { result } = renderHook(() => usePlacesKeyboard(2, onPick, () => {}));
    const enter = keyEvent('Enter');
    act(() => result.current.onKeyDown(enter));
    expect(onPick).not.toHaveBeenCalled();
    expect(enter.preventDefault).not.toHaveBeenCalled();
  });

  it('clamps at both ends and escape closes', () => {
    const onClose = vi.fn();
    const { result } = renderHook(() => usePlacesKeyboard(2, () => {}, onClose));
    act(() => result.current.onKeyDown(keyEvent('ArrowDown')));
    act(() => result.current.onKeyDown(keyEvent('ArrowUp')));
    act(() => result.current.onKeyDown(keyEvent('ArrowUp')));
    expect(result.current.activeIndex).toBe(0);
    for (let i = 0; i < 5; i++) act(() => result.current.onKeyDown(keyEvent('ArrowDown')));
    expect(result.current.activeIndex).toBe(1);
    act(() => result.current.onKeyDown(keyEvent('Escape')));
    expect(onClose).toHaveBeenCalled();
    expect(result.current.activeIndex).toBe(-1);
  });

  it('resets highlight when the list changes size', () => {
    const { result, rerender } = renderHook((p: { n: number }) => usePlacesKeyboard(p.n, () => {}, () => {}), { initialProps: { n: 2 } });
    act(() => result.current.onKeyDown(keyEvent('ArrowDown')));
    expect(result.current.activeIndex).toBe(0);
    rerender({ n: 3 });
    expect(result.current.activeIndex).toBe(-1);
  });
});
