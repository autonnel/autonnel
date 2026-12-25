import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import TagInput from './TagInput';

describe('TagInput', () => {
  it('adds a tag on comma and on Enter', () => {
    const onChange = vi.fn();
    const { rerender } = render(<TagInput value={[]} onChange={onChange} suggestions={[]} />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'vip,' } });
    expect(onChange).toHaveBeenLastCalledWith(['vip']);
    rerender(<TagInput value={['vip']} onChange={onChange} suggestions={[]} />);
    fireEvent.change(input, { target: { value: 'Hair' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith(['vip', 'Hair']);
  });

  it('ignores a case-different duplicate', () => {
    const onChange = vi.fn();
    render(<TagInput value={['vip']} onChange={onChange} suggestions={[]} />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'VIP' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('removes the last chip on Backspace in an empty input and a chip by its button', () => {
    const onChange = vi.fn();
    render(<TagInput value={['a', 'b']} onChange={onChange} suggestions={[]} />);
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Backspace' });
    expect(onChange).toHaveBeenLastCalledWith(['a']);
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag a' }));
    expect(onChange).toHaveBeenLastCalledWith(['b']);
  });

  it('suggests existing tags not yet chosen', () => {
    const onChange = vi.fn();
    render(<TagInput value={['vip']} onChange={onChange} suggestions={['vip', 'Hair', 'Home']} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'h' } });
    expect(screen.queryByRole('option', { name: 'vip' })).toBeNull();
    fireEvent.mouseDown(screen.getByRole('option', { name: 'Hair' }));
    expect(onChange).toHaveBeenLastCalledWith(['vip', 'Hair']);
  });

  it('lists every value on focus and narrows them as you type', () => {
    render(<TagInput value={[]} onChange={() => {}} suggestions={['Alpha', 'Beta', 'Gamma']} />);
    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Alpha', 'Beta', 'Gamma']);
    fireEvent.change(input, { target: { value: 'ta' } });
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Add "ta"', 'Beta']);
  });

  it('picks the highlighted option with the arrow keys and uses the listed spelling', () => {
    const onChange = vi.fn();
    render(<TagInput value={[]} onChange={onChange} suggestions={['Alpha', 'Beta']} />);
    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith(['Beta']);
    fireEvent.change(input, { target: { value: 'alpha' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith(['Alpha']);
  });

  describe('restricted', () => {
    it('adds only listed values and drops typed text', () => {
      const onChange = vi.fn();
      render(<TagInput restricted value={[]} onChange={onChange} suggestions={['Alpha', 'Beta']} />);
      const input = screen.getByRole('combobox') as HTMLInputElement;
      fireEvent.change(input, { target: { value: 'Other,' } });
      expect(screen.getByText('No listed value matches')).toBeTruthy();
      fireEvent.keyDown(input, { key: 'Enter' });
      fireEvent.blur(input);
      expect(onChange).not.toHaveBeenCalled();
      expect(input.value).toBe('');
      fireEvent.change(input, { target: { value: 'be' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(onChange).toHaveBeenLastCalledWith(['Beta']);
    });

    it('says where values come from when none are listed', () => {
      render(<TagInput restricted value={[]} onChange={() => {}} suggestions={[]} />);
      fireEvent.focus(screen.getByRole('combobox'));
      expect(screen.getByText(/An admin adds them in Settings > Tags/)).toBeTruthy();
    });
  });
});
