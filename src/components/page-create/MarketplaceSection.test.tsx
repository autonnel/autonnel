import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({ overlay: { IS_OVERLAY: false }, fetchMarketplaceTemplatePacks: vi.fn() }));

vi.mock('@/lib/dashboard/overlay', () => h.overlay);
vi.mock('@/lib/marketplace/public-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/marketplace/public-catalog')>();
  return { ...actual, fetchMarketplaceTemplatePacks: h.fetchMarketplaceTemplatePacks };
});

import MarketplaceSection from './MarketplaceSection';

const PACK = {
  slug: 'skincare-pack',
  kind: 'template' as const,
  title: 'Skincare pack',
  tagline: null,
  category: null,
  priceCents: 2900,
  currency: 'USD',
  heroImage: null,
  npmPackage: null,
};

beforeEach(() => {
  h.fetchMarketplaceTemplatePacks.mockReset();
  h.overlay.IS_OVERLAY = false;
});

describe('MarketplaceSection', () => {
  it('lists template packs in the OSS build', async () => {
    h.fetchMarketplaceTemplatePacks.mockResolvedValue([PACK]);
    render(<MarketplaceSection />);
    expect(await screen.findByText('Skincare pack')).toBeTruthy();
    expect(screen.getByText('$29')).toBeTruthy();
  });

  it('renders nothing and never fetches in an overlay deployment', () => {
    h.overlay.IS_OVERLAY = true;
    h.fetchMarketplaceTemplatePacks.mockResolvedValue([PACK]);
    const { container } = render(<MarketplaceSection />);
    expect(container.innerHTML).toBe('');
    expect(h.fetchMarketplaceTemplatePacks).not.toHaveBeenCalled();
  });
});
