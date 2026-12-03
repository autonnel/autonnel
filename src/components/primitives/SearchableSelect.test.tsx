import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { SearchableSelect } from './SearchableSelect';

const OPTIONS = [
  { value: '', label: 'All pages' },
  { value: 'p1', label: 'Prostate VSL -h115 (XHY3) with a very long name that must not stretch the toolbar' },
  { value: 'p2', label: 'Checkout B' },
  { value: 'p3', label: 'Thank you' },
];

describe('SearchableSelect', () => {
  it('filters options by the search text and picks with Enter', () => {
    const onChange = vi.fn();
    render(<SearchableSelect aria-label="Page" value="" options={OPTIONS} onChange={onChange} clearable={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Page' }));
    const search = screen.getByRole('textbox', { name: 'Search options' });
    fireEvent.change(search, { target: { value: 'check' } });
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Checkout B']);
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('p2');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('moves the highlight with arrow keys', () => {
    const onChange = vi.fn();
    render(<SearchableSelect aria-label="Page" value="" options={OPTIONS} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Page' }));
    const search = screen.getByRole('textbox', { name: 'Search options' });
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('p2');
  });

  it('keeps a hidden form value in sync and submits the enclosing form when uncontrolled', () => {
    const onSubmit = vi.fn((e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      return new FormData(e.currentTarget).get('page');
    });
    const { container } = render(
      <form onSubmit={onSubmit}>
        <SearchableSelect aria-label="Page" name="page" defaultValue="p3" options={OPTIONS} clearable={false} submitOnChange />
      </form>,
    );
    const hidden = container.querySelector('input[type="hidden"][name="page"]') as HTMLInputElement;
    expect(hidden.value).toBe('p3');
    expect(screen.getByRole('button', { name: 'Page' }).textContent).toBe('Thank you');

    fireEvent.click(screen.getByRole('button', { name: 'Page' }));
    fireEvent.click(screen.getByRole('option', { name: 'All pages' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.results[0].value).toBe('');
    expect(hidden.value).toBe('');
  });

  it('truncates a long selected label inside the trigger', () => {
    render(<SearchableSelect aria-label="Page" value="p1" options={OPTIONS} className="w-[200px]" />);
    const label = screen.getByRole('button', { name: 'Page' }).querySelector('span');
    expect(label?.className).toContain('truncate');
    expect(screen.getByRole('button', { name: 'Page' }).getAttribute('title')).toBe(OPTIONS[1].label);
  });
});
