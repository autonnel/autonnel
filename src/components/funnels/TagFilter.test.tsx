import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import TagFilter, { tagFilterLabel } from './TagFilter';

const options = [{ tag: 'Hair', count: 1 }, { tag: 'vip', count: 2 }];

describe('TagFilter', () => {
  it('labels an empty selection "All tags"', () => {
    expect(tagFilterLabel([])).toBe('All tags');
    expect(tagFilterLabel(['a', 'b'])).toBe('Tags: a, b');
  });

  it('renders the selection into a hidden form field', () => {
    const { container } = render(<TagFilter options={options} value={['Hair', 'vip']} name="tags" />);
    const hidden = container.querySelector('input[type="hidden"][name="tags"]') as HTMLInputElement;
    expect(hidden.value).toBe('Hair,vip');
  });

  it('toggles options in controlled mode, matching case-insensitively', () => {
    const onChange = vi.fn();
    render(<TagFilter options={options} value={['VIP']} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /Tags: VIP/ }));
    expect((screen.getByRole('checkbox', { name: /vip/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /Hair/ }));
    expect(onChange).toHaveBeenLastCalledWith(['VIP', 'Hair']);
    fireEvent.click(screen.getByRole('checkbox', { name: /vip/ }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('clears the selection', () => {
    const onChange = vi.fn();
    render(<TagFilter options={options} value={['vip']} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /Tags: vip/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});
