import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';

const h = vi.hoisted(() => ({ fetchMarketplaceItems: vi.fn() }));

vi.mock('@/lib/marketplace/public-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/marketplace/public-catalog')>();
  return { ...actual, fetchMarketplaceItems: h.fetchMarketplaceItems };
});

import MarketplacePage from './MarketplacePage';

const base = { tagline: null, category: null, currency: 'USD', heroImage: null, npmPackage: null };
const ITEMS = [
  { ...base, slug: 'oauth2', kind: 'plugin', title: 'OAuth2 login', priceCents: 4900 },
  { ...base, slug: 'ads-pro', kind: 'plugin', title: 'Ads pro', priceCents: 9900 },
  { ...base, slug: 'skincare-pack', kind: 'template', title: 'Skincare pack', priceCents: 2900 },
];

beforeEach(() => {
  h.fetchMarketplaceItems.mockReset();
});

describe('MarketplacePage', () => {
  it('shows the heading and a loading state, then plugins and templates with prices', async () => {
    h.fetchMarketplaceItems.mockResolvedValue({ ok: true, items: ITEMS });
    render(<MarketplacePage />);
    expect(screen.getByRole('heading', { name: 'Marketplace' })).toBeTruthy();
    expect(screen.getByText('Plugins and templates for Autonnel, sold on autonnel.com.')).toBeTruthy();
    expect(screen.getByText('Loading marketplace...')).toBeTruthy();

    const plugins = await screen.findByTestId('marketplace-group-plugin');
    expect(within(plugins).getByRole('heading', { name: /Plugins/ }).textContent).toContain('2');
    expect(within(plugins).getByText('OAuth2 login')).toBeTruthy();
    expect(within(plugins).getByText('$49')).toBeTruthy();
    expect(within(plugins).getByText('Ads pro')).toBeTruthy();
    expect(within(plugins).getByText('$99')).toBeTruthy();

    const templates = screen.getByTestId('marketplace-group-template');
    expect(within(templates).getByRole('heading', { name: /Templates/ }).textContent).toContain('1');
    expect(within(templates).getByText('Skincare pack')).toBeTruthy();
    expect(within(templates).getByText('$29')).toBeTruthy();
    expect(screen.queryByText('Loading marketplace...')).toBeNull();
  });

  it('opens the product page on autonnel.com in a new tab when a card is clicked', async () => {
    h.fetchMarketplaceItems.mockResolvedValue({ ok: true, items: ITEMS });
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    render(<MarketplacePage />);
    fireEvent.click(await screen.findByText('OAuth2 login'));
    expect(open).toHaveBeenCalledWith('https://autonnel.com/marketplace/oauth2', '_blank', 'noopener');
    open.mockRestore();
  });

  it('does not render a group that has no items', async () => {
    h.fetchMarketplaceItems.mockResolvedValue({ ok: true, items: [ITEMS[2]] });
    render(<MarketplacePage />);
    await screen.findByTestId('marketplace-group-template');
    expect(screen.queryByTestId('marketplace-group-plugin')).toBeNull();
    expect(screen.queryByRole('heading', { name: /Plugins/ })).toBeNull();
  });

  it('shows an error with a link to browse on autonnel.com when the catalog fails', async () => {
    h.fetchMarketplaceItems.mockResolvedValue({ ok: false });
    render(<MarketplacePage />);
    expect(await screen.findByText("Couldn't load the marketplace right now.")).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Browse on autonnel.com' });
    expect(link.getAttribute('href')).toBe('https://autonnel.com/marketplace');
    expect(screen.queryByText('Nothing is listed yet.')).toBeNull();
  });

  it('shows an empty state when nothing is listed', async () => {
    h.fetchMarketplaceItems.mockResolvedValue({ ok: true, items: [] });
    render(<MarketplacePage />);
    expect(await screen.findByText('Nothing is listed yet.')).toBeTruthy();
    expect(screen.queryByText("Couldn't load the marketplace right now.")).toBeNull();
  });
});
