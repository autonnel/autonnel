import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

const h = vi.hoisted(() => ({ apiCall: vi.fn() }));

vi.mock('@/lib/api/client', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, apiCall: h.apiCall };
});

import DomainsPanel, { mergePageCounts } from './DomainsPanel';

const DOMAINS = [
  { id: 'd1', domain: 'shop.example.com', isPrimary: true, pageCount: 3, storeName: 'Shop', fromEmail: 'hi@shop.example.com', noindex: false, ownStorage: false },
  { id: 'd2', domain: 'eu.example.com', isPrimary: false, pageCount: 0, storeName: null, fromEmail: null, noindex: false, ownStorage: true },
];

const DTO = { storeName: null, logoUrl: null, faviconUrl: null, fromEmail: null, fromName: null, replyTo: null, timeZone: null, noindex: false, staticSubdomain: null, storage: null };

function renderPanel(canManage: boolean, canManagePages = true) {
  return render(<DomainsPanel initialDomains={DOMAINS} initialNoindex={false} canManage={canManage} canManagePages={canManagePages} />);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('mergePageCounts', () => {
  it('takes counts by id and keeps the previous count for missing ids', () => {
    expect(mergePageCounts(DOMAINS, [{ id: 'd2', pageCount: 7 }]).map((d) => d.pageCount)).toEqual([3, 7]);
  });
});

describe('DomainsPanel', () => {
  it('badges domains without a payment account to domain managers', () => {
    const domains = [{ ...DOMAINS[0], paymentBound: true }, { ...DOMAINS[1], paymentBound: false }];
    const { unmount } = render(<DomainsPanel initialDomains={domains} initialNoindex={false} canManage canManagePages />);
    const rows = screen.getAllByRole('row').slice(1);
    expect(within(rows[0]).queryByText('No payment account')).toBeNull();
    expect(within(rows[1]).getByText('No payment account')).toBeTruthy();
    unmount();
    render(<DomainsPanel initialDomains={domains} initialNoindex={false} canManage={false} canManagePages />);
    expect(screen.queryByText('No payment account')).toBeNull();
  });

  it('links every domain to its own settings page', () => {
    renderPanel(true);
    expect(screen.getByRole('link', { name: 'shop.example.com' }).getAttribute('href')).toBe('/pages/domains/d1');
    expect(screen.getAllByRole('link', { name: 'Settings' }).map((a) => a.getAttribute('href'))).toEqual(['/pages/domains/d1', '/pages/domains/d2']);
    expect(screen.getAllByTestId('domain-page-count').map((c) => c.textContent)).toEqual(['3', '0']);
    expect(screen.getAllByTestId('domain-sender').map((c) => c.textContent)).toEqual(['hi@shop.example.com', 'Not set']);
  });

  it('has no default store name setting', () => {
    renderPanel(true);
    expect(screen.queryByText('Default store name')).toBeNull();
  });

  it('shows manage controls to domain managers only', () => {
    const { unmount } = renderPanel(true);
    expect(screen.getByText('Add domain')).toBeTruthy();
    expect(screen.getByText('Set as fallback default')).toBeTruthy();
    expect(screen.getAllByLabelText('Delete')).toHaveLength(2);
    expect(screen.getByText('Own storage')).toBeTruthy();
    unmount();
    renderPanel(false);
    expect(screen.queryByText('Add domain')).toBeNull();
    expect(screen.queryByText('Set as fallback default')).toBeNull();
    expect(screen.queryByLabelText('Delete')).toBeNull();
    expect(screen.queryByText('Own storage')).toBeNull();
    expect(screen.getAllByRole('link', { name: 'Settings' })).toHaveLength(2);
    expect((screen.getByRole('switch') as HTMLButtonElement).disabled).toBe(true);
  });

  it('moves the fallback default badge and refreshes counts after Set as fallback default', async () => {
    h.apiCall.mockImplementation(async (key: string) => {
      if (key === 'PUT /api/settings/domains/:id') return { ...DTO, id: 'd2', domain: 'eu.example.com', isPrimary: true };
      if (key === 'GET /api/settings/domains') {
        return [
          { ...DTO, id: 'd1', domain: 'shop.example.com', isPrimary: false, storeName: 'Shop', fromEmail: 'hi@shop.example.com' },
          { ...DTO, id: 'd2', domain: 'eu.example.com', isPrimary: true },
        ];
      }
      if (key === 'GET /api/page/domains') return [{ id: 'd1', pageCount: 3 }, { id: 'd2', pageCount: 5 }];
      throw new Error(`unexpected ${key}`);
    });
    renderPanel(true);
    fireEvent.click(screen.getByText('Set as fallback default'));
    fireEvent.click(screen.getByText('Make fallback default'));
    await waitFor(() => expect(screen.getAllByTestId('domain-page-count').map((c) => c.textContent)).toEqual(['3', '5']));
    const rows = screen.getAllByRole('row').slice(1);
    expect(within(rows[0]).queryByText('Fallback default')).toBeNull();
    expect(within(rows[1]).getByText('Fallback default')).toBeTruthy();
    expect(within(rows[0]).getByText('Set as fallback default')).toBeTruthy();
  });

  it('blocks deleting the fallback default domain while others exist', () => {
    renderPanel(true);
    fireEvent.click(screen.getAllByLabelText('Delete')[0]);
    expect(screen.getByTestId('domain-confirm').textContent).toContain('Set another domain as the fallback default first');
    expect(screen.queryByText('Delete domain')).toBeNull();
  });

  it('names the funnels whose URL is on the domain being deleted', () => {
    const domains = [DOMAINS[0], { ...DOMAINS[1], funnelUrls: ['Summer (/sale)', 'Winter (/w)'] }];
    render(<DomainsPanel initialDomains={domains} initialNoindex={false} canManage canManagePages />);
    fireEvent.click(screen.getAllByLabelText('Delete')[1]);
    expect(screen.getByTestId('domain-confirm').textContent).toContain('Summer (/sale), Winter (/w)');
  });

  it('keeps the list when the settings domain list is forbidden', async () => {
    const { ApiCallError } = await import('@/lib/api/client');
    h.apiCall.mockImplementation(async (key: string) => {
      if (key === 'DELETE /api/settings/domains/:id') return { success: true };
      if (key === 'GET /api/settings/domains') throw new ApiCallError(403, 'Forbidden');
      if (key === 'GET /api/page/domains') return [{ id: 'd1', pageCount: 4 }];
      throw new Error(`unexpected ${key}`);
    });
    renderPanel(true);
    fireEvent.click(screen.getAllByLabelText('Delete')[1]);
    const host = 'eu.example.com';
    expect((screen.getByText('Delete domain') as HTMLButtonElement).closest('button')!.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText(host), { target: { value: host } });
    fireEvent.click(screen.getByText('Delete domain'));
    await waitFor(() => expect(screen.getByText('Forbidden')).toBeTruthy());
    expect(screen.getAllByTestId('domain-page-count').map((c) => c.textContent)).toEqual(['4', '0']);
  });
});
