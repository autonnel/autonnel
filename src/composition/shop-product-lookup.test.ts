import { describe, it, expect, vi } from 'vitest';

vi.mock('./make-commerce-gateway', () => ({
  makeLiveStorefrontCatalogReadSide: vi.fn(),
  readSellingMarkets: vi.fn(),
}));
import { collectLiveSelectionProductIds, resolveLiveProductsSeed } from './shop-product-lookup';

const selector = (productIds: string[]) => ({
  type: 'VariantSelector',
  props: { selectedItems: { items: productIds.map((productId, i) => ({ id: `v${i}`, productId, productName: 'P', price: 1, quantity: 1 })), currency: 'USD' } },
});

describe('collectLiveSelectionProductIds', () => {
  it('collects unique product ids from selectors in content and nested zones only', () => {
    const data = {
      root: { props: {} },
      content: [selector(['a', 'b']), { type: 'BundleSelector', props: { selectedItems: [{ id: 'x', productId: 'ignored' }] } }],
      zones: { 'col:left': [selector(['b', 'c'])] },
    };
    expect(collectLiveSelectionProductIds(data)).toEqual(['a', 'b', 'c']);
  });

  it('accepts the legacy array selection shape', () => {
    const data = { content: [{ type: 'VariantSelector', props: { selectedItems: [{ id: 'v', productId: 'p', productName: 'P', price: 1, quantity: 1 }] } }] };
    expect(collectLiveSelectionProductIds(data)).toEqual(['p']);
  });
});

describe('resolveLiveProductsSeed', () => {
  it('skips the lookup without a currency or without selectors', async () => {
    expect(await resolveLiveProductsSeed({ content: [selector(['a'])] }, null)).toBeNull();
    expect(await resolveLiveProductsSeed({ content: [] }, 'USD')).toBeNull();
  });
});
