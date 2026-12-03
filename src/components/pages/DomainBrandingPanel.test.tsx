import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ apiCall: vi.fn() }));

vi.mock('@/lib/api/client', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, apiCall: h.apiCall };
});

import DomainBrandingPanel from './DomainBrandingPanel';
import type { DomainDto } from '@/contracts/site-config';

const BASE: DomainDto = {
  id: 'd1', domain: 'shop.example.com', isPrimary: true, staticSubdomain: null, storage: null,
  storeName: null, logoUrl: null, faviconUrl: null, fromEmail: null, fromName: null, replyTo: null, timeZone: null, noindex: null,
};

const toggle = () => screen.getByRole('switch', { name: 'Discourage search engines on this domain' });

beforeEach(() => {
  vi.clearAllMocks();
  h.apiCall.mockImplementation(async (_route: string, body: { identity: DomainDto }) => ({ ...BASE, ...body.identity }));
});

describe('DomainBrandingPanel noindex', () => {
  it('shows the inherited site-wide value faded while the domain has none', () => {
    render(<DomainBrandingPanel domain={BASE} siteNoindex />);
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    expect(toggle().className).toContain('opacity-40');
    expect(screen.getByText(/Follows the site-wide switch .*currently on/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Use site-wide setting' })).toBeNull();
  });

  it('toggling sets an explicit value, shown solid, and saves it', async () => {
    render(<DomainBrandingPanel domain={BASE} siteNoindex />);
    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(toggle().className).not.toContain('opacity-40');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(h.apiCall).toHaveBeenCalled());
    expect(h.apiCall.mock.calls[0][1].identity.noindex).toBe(false);
  });

  it('resets an explicit value back to the site-wide setting', async () => {
    render(<DomainBrandingPanel domain={{ ...BASE, noindex: true }} siteNoindex={false} />);
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    expect(toggle().className).not.toContain('opacity-40');
    fireEvent.click(screen.getByRole('button', { name: 'Use site-wide setting' }));
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(toggle().className).toContain('opacity-40');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(h.apiCall).toHaveBeenCalled());
    expect(h.apiCall.mock.calls[0][1].identity.noindex).toBeNull();
  });
});
