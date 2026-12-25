import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import TagsAutoSave from './TagsAutoSave';

const keys = [{ id: 'k', name: 'name', multi: true, requiredOn: [], isDefault: true, appliesTo: ['order' as const] }];
const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

const reply = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

describe('TagsAutoSave', () => {
  it('saves on change and shows the stored spelling', async () => {
    fetchMock.mockReturnValue(reply(200, { attributes: { name: ['VIP'] } }));
    render(<TagsAutoSave entity="order" url="/api/order/o1/tags" keys={keys} groups={[]} initial={{}} />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'vip' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.getByText('VIP')).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledWith('/api/order/o1/tags', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ attributes: { name: ['vip'] } }) }));
  });

  it('shows the server error and restores the previous tags', async () => {
    fetchMock.mockReturnValue(reply(400, { error: 'An order can have at most 20 tags' }));
    render(<TagsAutoSave entity="order" url="/api/order/o1/tags" keys={keys} groups={[]} initial={{ name: ['a'] }} />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'b' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.getByText('An order can have at most 20 tags')).toBeTruthy());
    expect(screen.queryByText('b')).toBeNull();
    expect(screen.getByText('a')).toBeTruthy();
  });
});

describe('TagsAutoSave overlapping edits', () => {
  it('sends one save at a time and the last save carries every tag', async () => {
    const resolvers: Array<(r: Response) => void> = [];
    fetchMock.mockImplementation(() => new Promise<Response>((res) => resolvers.push(res)));
    render(<TagsAutoSave entity="order" url="/api/order/o1/tags" keys={keys} groups={[]} initial={{}} />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'a' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.change(input, { target: { value: 'b' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    resolvers[0](new Response(JSON.stringify({ attributes: { name: ['a'] } }), { status: 200 }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ attributes: { name: ['a', 'b'] } });
    resolvers[1](new Response(JSON.stringify({ attributes: { name: ['a', 'b'] } }), { status: 200 }));
    await waitFor(() => expect(screen.getByText('b')).toBeTruthy());
    expect(screen.getByText('a')).toBeTruthy();
  });

  it('rolls back to the last confirmed tags when a queued save fails', async () => {
    const resolvers: Array<(r: Response) => void> = [];
    fetchMock.mockImplementation(() => new Promise<Response>((res) => resolvers.push(res)));
    render(<TagsAutoSave entity="order" url="/api/order/o1/tags" keys={keys} groups={[]} initial={{}} />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'a' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.change(input, { target: { value: 'b' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    resolvers[0](new Response(JSON.stringify({ attributes: { name: ['a'] } }), { status: 200 }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    resolvers[1](new Response(JSON.stringify({ error: 'nope' }), { status: 400 }));
    await waitFor(() => expect(screen.getByText('nope')).toBeTruthy());
    expect(screen.getByText('a')).toBeTruthy();
    expect(screen.queryByText('b')).toBeNull();
  });
});
