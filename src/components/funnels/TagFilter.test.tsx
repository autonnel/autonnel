import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import TagFilter, { tagFilterLabel } from './TagFilter';

const name = { key: 'name', single: false, options: [{ value: 'Hair', count: 1 }, { value: 'vip', count: 2 }] };
const project = { key: 'Project', single: true, options: [{ value: 'Alpha', count: 3 }, { value: 'Beta' }], unset: 4 };
const box = (label: RegExp) => screen.getByRole('checkbox', { name: label }) as HTMLInputElement;
const open = () => fireEvent.click(screen.getByRole('button', { expanded: false }));

describe('TagFilter', () => {
  it('labels the selection', () => {
    expect(tagFilterLabel([], [name])).toBe('All tags');
    expect(tagFilterLabel(['name:a', 'b'], [name])).toBe('Tags: a, b');
    expect(tagFilterLabel(['Project:Alpha', 'Project:'], [name, project])).toBe('Tags: Project: Alpha, Project: not set');
  });

  it('renders the selection into a hidden form field', () => {
    const { container } = render(<TagFilter groups={[name]} value={['name:Hair', 'vip']} name="tags" />);
    expect((container.querySelector('input[type="hidden"][name="tags"]') as HTMLInputElement).value).toBe('name:Hair,vip');
  });

  it('gives a bare value its key once the selection changes, so values of one key stay alternatives', () => {
    const onChange = vi.fn();
    render(<TagFilter groups={[name, project]} value={['hair']} onChange={onChange} />);
    open();
    fireEvent.click(box(/vip/));
    expect(onChange).toHaveBeenCalledWith(['name:Hair', 'name:vip']);
  });

  it('opens to the left when it would run off the right edge', () => {
    const { container } = render(<TagFilter groups={[name]} value={[]} />);
    const root = container.firstElementChild as HTMLElement;
    const at = (left: number) => { root.getBoundingClientRect = () => ({ left, right: left + 90 }) as DOMRect; };
    const menu = () => screen.getByPlaceholderText('Search tags').closest('.absolute')!.className;
    at(window.innerWidth - 100);
    open();
    expect(menu()).toContain('right-0');
    fireEvent.click(screen.getByRole('button', { expanded: true }));
    at(20);
    open();
    expect(menu()).toContain('left-0');
  });

  it('shows a lone key as a plain list without heading or "Not set"', () => {
    render(<TagFilter groups={[{ ...project }]} value={[]} />);
    open();
    expect(screen.queryByText('Project')).toBeNull();
    expect(screen.queryByText('Not set')).toBeNull();
    expect(box(/Alpha/)).toBeTruthy();
  });

  it('groups values under their key and emits key:value in one click', () => {
    const onChange = vi.fn();
    render(<TagFilter groups={[name, project]} value={['name:vip']} onChange={onChange} />);
    open();
    expect(screen.getByText('Project')).toBeTruthy();
    fireEvent.click(box(/Alpha/));
    expect(onChange).toHaveBeenLastCalledWith(['name:vip', 'Project:Alpha']);
    fireEvent.click(box(/Not set/));
    expect(onChange).toHaveBeenLastCalledWith(['name:vip', 'Project:']);
    fireEvent.click(box(/vip/));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('matches a bare value from an old link, ignoring case, and can untick it', () => {
    const onChange = vi.fn();
    render(<TagFilter groups={[name, project]} value={['VIP']} onChange={onChange} />);
    open();
    expect(box(/vip/).checked).toBe(true);
    fireEvent.click(box(/vip/));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('searches values and key names', () => {
    render(<TagFilter groups={[name, project]} value={[]} />);
    open();
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'hai' } });
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    fireEvent.change(search, { target: { value: 'proj' } });
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    fireEvent.change(search, { target: { value: 'zzz' } });
    expect(screen.getByText('No matching tags')).toBeTruthy();
  });

  it('clears the selection', () => {
    const onChange = vi.fn();
    render(<TagFilter groups={[name]} value={['name:vip']} onChange={onChange} />);
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});
