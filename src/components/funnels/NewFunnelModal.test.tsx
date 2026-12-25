import { beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ apiCall: vi.fn() }));
vi.mock('@/lib/api/client', async (orig) => ({ ...(await orig<typeof import('@/lib/api/client')>()), apiCall: h.apiCall }));

import NewFunnelModal from './NewFunnelModal';

const key = (name: string, required: boolean) => ({ id: name, name, multi: false, requiredOn: required ? ['funnel'] : [], isDefault: false, appliesTo: ['funnel'] });
const posts = () => h.apiCall.mock.calls.filter((c) => c[0] === 'POST /api/funnel');
const open = async () => {
  render(<NewFunnelModal />);
  await act(async () => { window.dispatchEvent(new CustomEvent('autonnel:new-funnel')); });
  fireEvent.change(screen.getByPlaceholderText('Holiday Promo Funnel'), { target: { value: 'F' } });
};

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, '', '/funnels');
  h.apiCall.mockImplementation(async (k: string) => {
    if (k === 'GET /api/funnel/tags') return { keys: [key('Project', true), key('Owner', false)], groups: [{ key: 'Project', single: true, options: [{ value: 'Alpha' }] }] };
    throw new Error('stop');
  });
});

describe('NewFunnelModal tags', () => {
  it('asks for required keys only and blocks creation without them', async () => {
    await open();
    expect(await screen.findByLabelText('Project')).toBeTruthy();
    expect(screen.queryByLabelText('Owner')).toBeNull();
    fireEvent.click(screen.getByText('Create funnel'));
    expect(screen.getByText('Project is required')).toBeTruthy();
    expect(posts()).toHaveLength(0);
  });

  it('sends the chosen values', async () => {
    await open();
    const input = await screen.findByLabelText('Project');
    fireEvent.change(input, { target: { value: 'Alpha' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(screen.getByText('Create funnel'));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0][1]).toEqual({ name: 'F', description: undefined, attributes: { Project: ['Alpha'] } });
  });
});
