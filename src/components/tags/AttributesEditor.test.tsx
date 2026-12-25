import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import AttributesEditor from './AttributesEditor';
import type { TagKeyInfo } from '@/lib/tags/filter';

const key = (name: string, over: Partial<TagKeyInfo> = {}): TagKeyInfo => ({ id: name, name, multi: true, requiredOn: [], isDefault: false, appliesTo: ['funnel'], ...over });
const keys = [key('name', { isDefault: true }), key('Project', { multi: false, requiredOn: ['funnel'] })];
const groups = [
  { key: 'name', single: false, options: [{ value: 'vip' }] },
  { key: 'Project', single: true, options: [{ value: 'Alpha' }, { value: 'Beta' }] },
];
const enter = (label: string, value: string) => {
  const input = screen.getByLabelText(label);
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: 'Enter' });
};

describe('AttributesEditor', () => {
  it('adds to a multi-value key and keeps the other keys', () => {
    const onChange = vi.fn();
    render(<AttributesEditor entity="funnel" keys={keys} groups={groups} value={{ name: ['a'], Project: ['Alpha'] }} onChange={onChange} />);
    enter('name', 'b');
    expect(onChange).toHaveBeenCalledWith({ name: ['a', 'b'], Project: ['Alpha'] });
  });

  it('replaces the value of a single-value key', () => {
    const onChange = vi.fn();
    render(<AttributesEditor entity="funnel" keys={keys} groups={groups} value={{ Project: ['Alpha'] }} onChange={onChange} />);
    enter('Project', 'New one');
    expect(onChange).toHaveBeenCalledWith({ Project: ['New one'] });
  });

  it('lists the values of a single-value key on focus', () => {
    const onChange = vi.fn();
    render(<AttributesEditor entity="funnel" keys={keys} groups={groups} value={{}} onChange={onChange} />);
    fireEvent.focus(screen.getByLabelText('Project'));
    fireEvent.mouseDown(screen.getByText('Beta'));
    expect(onChange).toHaveBeenCalledWith({ Project: ['Beta'] });
  });

  it('removes the key when its last value goes', () => {
    const onChange = vi.fn();
    render(<AttributesEditor entity="funnel" keys={keys} groups={groups} value={{ Project: ['Alpha'] }} onChange={onChange} />);
    fireEvent.click(screen.getByLabelText('Remove tag Alpha'));
    expect(onChange).toHaveBeenCalledWith({});
  });

  it('marks keys required on this type, and shows no key label when only the default key exists', () => {
    const { rerender } = render(<AttributesEditor entity="funnel" keys={keys} groups={groups} value={{}} onChange={() => {}} />);
    expect(screen.getByText('Required')).toBeTruthy();
    rerender(<AttributesEditor entity="order" keys={keys} groups={groups} value={{}} onChange={() => {}} />);
    expect(screen.queryByText('Required')).toBeNull();
    rerender(<AttributesEditor entity="funnel" keys={[keys[0]]} groups={groups} value={{}} onChange={() => {}} />);
    expect(screen.queryByText('name')).toBeNull();
  });

  it('only offers listed values on a restricted key', () => {
    const onChange = vi.fn();
    const closed = [key('Project', { multi: false, restricted: true })];
    render(<AttributesEditor entity="funnel" keys={closed} groups={groups} value={{}} onChange={onChange} />);
    enter('Project', 'New one');
    expect(onChange).not.toHaveBeenCalled();
    enter('Project', 'bet');
    expect(onChange).toHaveBeenCalledWith({ Project: ['Beta'] });
  });
});
