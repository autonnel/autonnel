import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { VariantSelector } from './VariantSelector';
import { LanguageProvider, CurrencyProvider } from '../LanguageContext';
import type { ProductSelectionData } from './product-selection-types';

const selection: ProductSelectionData = {
  currency: 'USD',
  items: [
    { id: 'v5', productId: 'p', productName: 'Hair Care Serum', variantName: '5x Bottles', price: 89.9, comparePrice: 199.9, quantity: 1, currency: 'USD', isMostPopular: true, thumbnail: 'https://img.test/5.png' },
    { id: 'v10', productId: 'p', productName: 'Hair Care Serum', variantName: '10x Bottles', price: 119.9, comparePrice: 239.9, quantity: 1, currency: 'USD' },
    { id: 'v1', productId: 'p', productName: 'Hair Care Serum', variantName: '1x Bottle', price: 29.9, quantity: 1, currency: 'USD' },
  ],
};

function mount(language = 'en') {
  return render(
    <LanguageProvider value={language}>
      <CurrencyProvider value="USD">
        <VariantSelector theme="tile" accentColor="#22c55e" selectedItems={selection} />
      </CurrencyProvider>
    </LanguageProvider>,
  );
}

const tiles = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLElement>('.old-product-tile-item'));
const hasCheck = (tile: HTMLElement) => tile.querySelector('polyline') !== null;

describe('VariantSelector tile theme', () => {
  it('renders centered tiles with price, original price and the badge ribbon', () => {
    const { container } = mount();
    const all = tiles(container);
    expect(all).toHaveLength(3);
    expect(screen.getByText('Most Popular')).toBeTruthy();
    expect(all[0].textContent).toContain('$89.90');
    expect(all[0].textContent).toContain('orig: $199.90');
    expect(all[2].textContent).not.toContain('orig:');
    expect(all[1].querySelector('[aria-hidden="true"]')).not.toBeNull();
  });

  it('marks the first tile selected and moves the check on click', () => {
    const { container } = mount();
    let all = tiles(container);
    expect(all.map(hasCheck)).toEqual([true, false, false]);
    fireEvent.click(all[1]);
    all = tiles(container);
    expect(all.map(hasCheck)).toEqual([false, true, false]);
    expect(all[1].style.border).toBe('2px solid #22c55e');
  });

  it('translates the original price label', () => {
    const { container } = mount('de');
    expect(tiles(container)[0].textContent).toContain('statt');
  });
});
