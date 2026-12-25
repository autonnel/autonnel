import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import OrderBulkTags from './OrderBulkTags';

const fetchMock = vi.fn();
let reload: ReturnType<typeof vi.fn>;

function checkbox(id: string, checked: boolean) {
  const el = document.createElement('input');
  el.type = 'checkbox';
  el.dataset.orderSelect = '';
  el.value = id;
  el.checked = checked;
  document.body.appendChild(el);
  return el;
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  reload = vi.fn();
});
afterEach(() => {
  document.querySelectorAll('[data-order-select]').forEach((el) => el.remove());
});

describe('OrderBulkTags', () => {
  it('stays hidden until a row is checked', () => {
    checkbox('o1', false);
    render(<OrderBulkTags suggestions={[]} onDone={reload} />);
    expect(screen.queryByText(/selected/)).toBeNull();
  });

  it('adds a tag to the checked rows and reports the result', async () => {
    const a = checkbox('o1', false);
    checkbox('o2', true);
    render(<OrderBulkTags suggestions={[]} onDone={reload} />);
    act(() => {
      a.checked = true;
      a.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(screen.getByText('2 selected')).toBeTruthy();
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ updated: ['o1'], skipped: [{ id: 'o2', reason: 'TOO_MANY_TAGS' }] }), { status: 200 }),
    );
    fireEvent.change(screen.getByLabelText('Tag'), { target: { value: 'x' } });
    fireEvent.blur(screen.getByLabelText('Tag'));
    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    await waitFor(() => expect(screen.getByText('1 updated, 1 skipped (too many tags)')).toBeTruthy());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ orderIds: ['o1', 'o2'], add: ['x'] });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/order/tags/bulk');
  });

  it('removes a tag from the checked rows', async () => {
    checkbox('o1', true);
    render(<OrderBulkTags suggestions={[]} onDone={reload} />);
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ updated: ['o1'], skipped: [] }), { status: 200 }));
    fireEvent.change(screen.getByLabelText('Tag'), { target: { value: 'VIP' } });
    fireEvent.blur(screen.getByLabelText('Tag'));
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag' }));
    await waitFor(() => expect(screen.getByText('1 updated')).toBeTruthy());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ orderIds: ['o1'], remove: ['VIP'] });
  });

  it('only takes a listed tag when the key is restricted', async () => {
    checkbox('o1', true);
    render(<OrderBulkTags restricted suggestions={['VIP', 'Wholesale']} onDone={reload} />);
    const input = screen.getByLabelText('Tag');
    fireEvent.change(input, { target: { value: 'other' } });
    fireEvent.blur(input);
    expect((screen.getByRole('button', { name: 'Add tag' }) as HTMLButtonElement).disabled).toBe(true);
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ updated: ['o1'], skipped: [] }), { status: 200 }));
    fireEvent.change(input, { target: { value: 'whole' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    await waitFor(() => expect(screen.getByText('1 updated')).toBeTruthy());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ orderIds: ['o1'], add: ['Wholesale'] });
  });
});
