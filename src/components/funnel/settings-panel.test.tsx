import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ apiCall: vi.fn() }));
vi.mock('@/lib/api/client', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, apiCall: h.apiCall };
});

import { ApiCallError } from '@/lib/api/client';
import FunnelSettings from './settings-panel';

const funnel = { id: 'f1', name: 'Main', description: null, attributes: {} as Record<string, string[]>, url: null, createdAt: '2026-01-01', updatedAt: '2026-01-01' };
const withUrl = { ...funnel, url: { domain: 'shop.com', path: 'sale', followsPage: false } };
const following = { ...funnel, url: { domain: 'shop.com', path: 'lp-2', followsPage: true } };
const reload = vi.fn();
const tagKeys = [{ id: 'k0', name: 'name', multi: true, requiredOn: [], isDefault: true, appliesTo: ['funnel'] }, { id: 'k1', name: 'Project', multi: false, requiredOn: ['funnel'], isDefault: false, appliesTo: ['funnel'] }];

const show = (f: typeof funnel | typeof withUrl | typeof following, over = {}) =>
  render(<FunnelSettings funnel={f} domains={['shop.com', 'eu.com']} pageUrl="https://shop.com/lp" onUrlChanged={reload} {...over} />);
const domain = () => screen.getByLabelText('Funnel URL domain') as unknown as HTMLSelectElement;
const path = () => screen.queryByLabelText('Funnel URL path') as unknown as HTMLInputElement | null;
const save = () => screen.getByText('Save changes').closest('button')!;
const puts = () => h.apiCall.mock.calls.filter((c) => c[0] === 'PUT /api/funnel/:funnelId');

beforeEach(() => {
  vi.clearAllMocks();
  h.apiCall.mockImplementation(async (key: string, body: any) => (key === 'GET /api/funnel/tags' ? { keys: tagKeys, groups: [] } : { ...funnel, ...body }));
});

describe('funnel URL setting', () => {
  it('shows the first page address while no URL is set', () => {
    show(funnel);
    expect(domain().value).toBe('');
    expect(path()!.value).toBe('');
    expect(screen.getByTestId('funnel-url-current').textContent).toContain('https://shop.com/lp');
    expect(save().disabled).toBe(true);
  });

  it('says so when the first page has no address either', () => {
    show(funnel, { pageUrl: null });
    expect(screen.getByTestId('funnel-url-current').textContent).toContain('no address');
  });

  it('sets a URL and previews it', async () => {
    show(funnel);
    fireEvent.change(domain(), { target: { value: 'eu.com' } });
    expect(save().disabled).toBe(true);
    fireEvent.change(path()!, { target: { value: '/summer/' } });
    expect(screen.getByTestId('funnel-url-current').textContent).toContain('https://eu.com/summer');
    fireEvent.click(save());
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(puts()[0][1]).toEqual({ name: 'Main', description: '', url: { domain: 'eu.com', path: 'summer' } });
  });

  it('warns before the address in use stops working, and clears it', async () => {
    show(withUrl);
    expect(screen.queryByText(/will stop working/)).toBeNull();
    fireEvent.change(domain(), { target: { value: '' } });
    // Same address, now following the first page.
    expect(screen.queryByText(/will stop working/)).toBeNull();
    fireEvent.change(path()!, { target: { value: '' } });
    expect(screen.getByText(/https:\/\/shop.com\/sale will stop working/)).toBeTruthy();
    fireEvent.click(save());
    await waitFor(() => expect(puts()[0][1].url).toBeNull());
  });

  it('edits the path of a URL that follows the first page without fixing its domain', async () => {
    show(following);
    expect(domain().value).toBe('');
    expect(path()!.value).toBe('lp-2');
    expect(screen.getByTestId('funnel-url-current').textContent).toContain('https://shop.com/lp-2');
    fireEvent.change(path()!, { target: { value: 'summer' } });
    expect(screen.getByText(/https:\/\/shop.com\/lp-2 will stop working/)).toBeTruthy();
    fireEvent.click(save());
    await waitFor(() => expect(puts()[0][1].url).toEqual({ path: 'summer' }));
  });

  it('leaves the URL out of unrelated saves', async () => {
    show(withUrl);
    fireEvent.change(screen.getByPlaceholderText('Enter funnel name'), { target: { value: 'New' } });
    fireEvent.click(save());
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0][1]).not.toHaveProperty('url');
    expect(reload).not.toHaveBeenCalled();
  });

  it('shows why an address was refused and keeps what was typed', async () => {
    h.apiCall.mockImplementation(async (key: string) => {
      if (key === 'GET /api/funnel/tags') return { keys: tagKeys, groups: [] };
      throw new ApiCallError(409, 'shop.com/lp is already the address of page "LP"');
    });
    show(funnel);
    fireEvent.change(domain(), { target: { value: 'shop.com' } });
    fireEvent.change(path()!, { target: { value: 'lp' } });
    fireEvent.click(save());
    expect(await screen.findByText(/already the address of page "LP"/)).toBeTruthy();
    expect(path()!.value).toBe('lp');
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('tags', () => {
  it('sends only the keys that changed', async () => {
    show({ ...funnel, attributes: { name: ['vip'], Project: ['A'] } });
    const input = await screen.findByLabelText('Project');
    fireEvent.change(input, { target: { value: 'B' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(save());
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0][1].attributes).toEqual({ Project: ['B'] });
  });

  it('leaves tags out of a save that does not touch them, so a missing required key does not block it', async () => {
    show(funnel);
    fireEvent.change(screen.getByPlaceholderText('Enter funnel name'), { target: { value: 'New' } });
    fireEvent.click(save());
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0][1]).not.toHaveProperty('attributes');
  });
});
