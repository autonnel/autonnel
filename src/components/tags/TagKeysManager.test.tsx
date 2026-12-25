import { beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const h = vi.hoisted(() => ({ apiCall: vi.fn() }));
vi.mock('@/lib/api/client', async (orig) => ({ ...(await orig<typeof import('@/lib/api/client')>()), apiCall: h.apiCall }));

import { ApiCallError } from '@/lib/api/client';
import TagKeysManager from './TagKeysManager';

const value = (id: string, v: string, funnel: number) => ({ id, value: v, counts: { funnel, order: 0, ad_account: 0 } });
const keys = [
  { id: 'k0', name: 'name', multi: true, requiredOn: [], isDefault: true, appliesTo: ['funnel', 'order', 'ad_account'], values: [value('v1', 'HY', 107), value('v2', 'old', 3)] },
  { id: 'k1', name: 'Project', multi: false, requiredOn: ['funnel'], isDefault: false, appliesTo: ['funnel'], values: [] },
];
const types = [
  { id: 'funnel', label: 'Funnels', plural: 'funnels', requirable: true },
  { id: 'order', label: 'Orders', plural: 'orders', requirable: false },
  { id: 'ad_account', label: 'Ad accounts', plural: 'ad accounts', requirable: false },
];
const things = { id: 'plugin:test-thing', label: 'Things', plural: 'things', requirable: false };
let replies: Record<string, (input: any) => unknown>;
const calls = (key: string) => h.apiCall.mock.calls.filter((c) => c[0] === key);
const keyCard = (name: string) => within(screen.getByTestId(`tag-key-${name}`));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('confirm', vi.fn(() => true));
  replies = { 'GET /api/settings/tags': () => ({ keys, types }) };
  h.apiCall.mockImplementation(async (key: string, input: any) => (replies[key] ? replies[key](input) : { ok: true }));
});
const show = async () => {
  render(<TagKeysManager />);
  await screen.findByTestId('tag-key-name');
};

describe('TagKeysManager', () => {
  it('lists keys with their rules and usage, and protects the default key', async () => {
    await show();
    expect(keyCard('name').getByText('107')).toBeTruthy();
    expect(keyCard('Project').getByText('Required on funnels')).toBeTruthy();
    expect(keyCard('name').queryByLabelText('Delete key name')).toBeNull();
    expect(keyCard('Project').getByLabelText('Delete key Project')).toBeTruthy();
  });

  it('creates a key', async () => {
    await show();
    fireEvent.click(screen.getByText('New key'));
    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'Owner' } });
    fireEvent.click(screen.getByText('Create key'));
    await waitFor(() => expect(calls('POST /api/settings/tags')).toHaveLength(1));
    expect(calls('POST /api/settings/tags')[0][1]).toEqual({ name: 'Owner', multi: false, requiredOn: [], appliesTo: ['funnel'], restricted: false });
  });

  it('offers Required only on types people create, and only while the key is used on them', async () => {
    await show();
    fireEvent.click(screen.getByText('New key'));
    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'Owner' } });
    expect(screen.queryByLabelText('Required on orders')).toBeNull();
    expect(screen.queryByLabelText('Required on ad accounts')).toBeNull();
    const required = screen.getByLabelText('Required on funnels') as HTMLInputElement;
    fireEvent.click(required);
    fireEvent.click(screen.getByLabelText('Funnels'));
    expect(required.disabled).toBe(true);
    expect(required.checked).toBe(false);
    fireEvent.click(screen.getByLabelText('Orders'));
    fireEvent.click(screen.getByText('Create key'));
    await waitFor(() => expect(calls('POST /api/settings/tags')).toHaveLength(1));
    expect(calls('POST /api/settings/tags')[0][1]).toEqual({ name: 'Owner', multi: false, requiredOn: [], appliesTo: ['order'], restricted: false });
  });

  it('offers a type registered by a plugin, counts it, and links only core objects in conflicts', async () => {
    const thing = { ...keys[1], id: 'k2', name: 'Owner', requiredOn: [], appliesTo: ['plugin:test-thing'], values: [{ id: 'v9', value: 'Maria', counts: { funnel: 0, order: 0, ad_account: 0, 'plugin:test-thing': 42 } }] };
    replies['GET /api/settings/tags'] = () => ({ keys: [...keys, thing], types: [...types, things] });
    replies['POST /api/settings/tags/values/move'] = () => ({ moved: 0, conflicts: [{ entity: 'plugin:test-thing', id: 'x/1', label: 'Thing 1', value: 'Maria' }] });
    await show();
    expect(keyCard('Owner').getByText('42')).toBeTruthy();
    fireEvent.click(keyCard('Owner').getByLabelText('Delete key Owner'));
    expect(vi.mocked(confirm).mock.calls[0][0]).toContain('42 things');
    fireEvent.click(keyCard('Owner').getAllByRole('checkbox')[0]);
    fireEvent.change(keyCard('Owner').getByRole('combobox'), { target: { value: 'k1' } });
    fireEvent.click(keyCard('Owner').getByText('Move'));
    const label = await keyCard('Owner').findByText(/Thing 1/);
    expect(label.closest('a')).toBeNull();
    fireEvent.click(screen.getByText('New key'));
    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'Lead' } });
    fireEvent.click(screen.getByLabelText('Funnels'));
    fireEvent.click(screen.getByLabelText('Things'));
    expect(screen.queryByLabelText('Required on things')).toBeNull();
    fireEvent.click(screen.getByText('Create key'));
    await waitFor(() => expect(calls('POST /api/settings/tags')).toHaveLength(1));
    expect(calls('POST /api/settings/tags')[0][1]).toMatchObject({ appliesTo: ['plugin:test-thing'] });
  });

  it('saves a key that still holds a type whose plugin is gone', async () => {
    replies['GET /api/settings/tags'] = () => ({ keys: [keys[0], { ...keys[1], appliesTo: ['funnel', 'plugin:gone'] }], types });
    await show();
    fireEvent.click(keyCard('Project').getByLabelText('Edit key Project'));
    fireEvent.click(screen.getByText('Save key'));
    await waitFor(() => expect(calls('PUT /api/settings/tags/:keyId')).toHaveLength(1));
    expect(calls('PUT /api/settings/tags/:keyId')[0][1]).toMatchObject({ appliesTo: ['funnel'] });
  });

  it('creates a key required on funnels', async () => {
    await show();
    fireEvent.click(screen.getByText('New key'));
    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'Owner' } });
    fireEvent.click(screen.getByLabelText('Required on funnels'));
    fireEvent.click(screen.getByText('Create key'));
    await waitFor(() => expect(calls('POST /api/settings/tags')).toHaveLength(1));
    expect(calls('POST /api/settings/tags')[0][1]).toMatchObject({ requiredOn: ['funnel'], appliesTo: ['funnel'] });
  });

  it('shows the server error in the form', async () => {
    replies['POST /api/settings/tags'] = () => { throw new ApiCallError(400, 'Tag key "Owner" already exists'); };
    await show();
    fireEvent.click(screen.getByText('New key'));
    fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'Owner' } });
    fireEvent.click(screen.getByText('Create key'));
    expect(await screen.findByText('Tag key "Owner" already exists')).toBeTruthy();
  });

  it('moves selected values and lists conflicts with links', async () => {
    replies['POST /api/settings/tags/values/move'] = () => ({ moved: 106, conflicts: [{ entity: 'funnel', id: 'f1', label: 'Summer', value: 'HY' }] });
    await show();
    fireEvent.click(keyCard('name').getByLabelText('Select HY'));
    fireEvent.change(keyCard('name').getByLabelText('Move to key'), { target: { value: 'k1' } });
    fireEvent.click(keyCard('name').getByText('Move'));
    const link = (await screen.findByText('Summer')) as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/funnel/f1/settings');
    expect(screen.getByText(/Moved 106/)).toBeTruthy();
    expect(calls('POST /api/settings/tags/values/move')[0][1]).toEqual({ valueIds: ['v1'], toKeyId: 'k1' });
  });

  it('renames a value', async () => {
    await show();
    fireEvent.click(keyCard('name').getByLabelText('Rename old'));
    const input = keyCard('name').getByLabelText('New name for old');
    fireEvent.change(input, { target: { value: 'new' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(calls('PUT /api/settings/tags/values/:valueId')).toHaveLength(1));
    expect(calls('PUT /api/settings/tags/values/:valueId')[0].slice(1)).toEqual([{ value: 'new' }, { params: { valueId: 'v2' } }]);
  });

  it('says how many objects lose a value before deleting it', async () => {
    await show();
    fireEvent.click(keyCard('name').getByLabelText('Delete HY'));
    expect((globalThis.confirm as any).mock.calls[0][0]).toContain('107 funnels');
    await waitFor(() => expect(calls('DELETE /api/settings/tags/values/:valueId')).toHaveLength(1));
  });

  it('reorders keys', async () => {
    await show();
    fireEvent.click(keyCard('Project').getByLabelText('Move Project up'));
    await waitFor(() => expect(calls('PUT /api/settings/tags')).toHaveLength(1));
    expect(calls('PUT /api/settings/tags')[0][1]).toEqual({ order: ['k1', 'k0'] });
  });

  it('turns on listed values only for a key', async () => {
    await show();
    fireEvent.click(keyCard('Project').getByLabelText('Edit key Project'));
    fireEvent.click(screen.getByLabelText('Only allow listed values'));
    fireEvent.click(screen.getByText('Save key'));
    await waitFor(() => expect(calls('PUT /api/settings/tags/:keyId')).toHaveLength(1));
    expect(calls('PUT /api/settings/tags/:keyId')[0][1]).toMatchObject({ restricted: true });
    expect(calls('PUT /api/settings/tags/:keyId')[0][2]).toEqual({ params: { keyId: 'k1' } });
  });

  it('adds a value to a key', async () => {
    await show();
    fireEvent.change(keyCard('Project').getByLabelText('New value for Project'), { target: { value: ' Alpha ' } });
    fireEvent.click(keyCard('Project').getByText('Add value'));
    await waitFor(() => expect(calls('POST /api/settings/tags/:keyId/values')).toHaveLength(1));
    expect(calls('POST /api/settings/tags/:keyId/values')[0].slice(1)).toEqual([{ value: 'Alpha' }, { params: { keyId: 'k1' } }]);
    await waitFor(() => expect((keyCard('Project').getByLabelText('New value for Project') as HTMLInputElement).value).toBe(''));
  });

  it('lets the default key be used on plugin types, but not taken off core types', async () => {
    replies['GET /api/settings/tags'] = () => ({ keys, types: [...types, things] });
    await show();
    fireEvent.click(keyCard('name').getByLabelText('Edit key name'));
    expect((screen.getByLabelText('Funnels') as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Things'));
    fireEvent.click(screen.getByText('Save key'));
    await waitFor(() => expect(calls('PUT /api/settings/tags/:keyId')).toHaveLength(1));
    expect(calls('PUT /api/settings/tags/:keyId')[0][1].appliesTo).toEqual(['funnel', 'order', 'ad_account', 'plugin:test-thing']);
  });
});
