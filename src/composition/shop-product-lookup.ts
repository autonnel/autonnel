import pLimit from 'p-limit';
import { toShopProductDto } from '@/lib/storefront/shop-catalog.mapper';
import { normalizeSelection } from '@/components/builder/blocks/product-selection-types';
import type { LiveProductsSeed } from '@/components/builder/live-pricing';
import type { StorefrontCatalogReadPort } from '@/modules/commerce-gateway/application/ports/inbound';
import type { ShopProductDto } from '@/contracts/shop';
import { createLogger } from '@/lib/logger';
import { marketForCurrency } from './checkout-market';
import { makeLiveStorefrontCatalogReadSide, readSellingMarkets } from './make-commerce-gateway';

// A public URL must not amplify into unbounded outbound calls against the commerce provider.
export const MAX_PRODUCT_IDS = 50;
export const PRODUCT_LOOKUP_CONCURRENCY = 6;
const SEED_TIMEOUT_MS = 2500;
// Components whose islands price their selection through useLiveSelection.
const LIVE_SELECTION_COMPONENTS = new Set(['VariantSelector']);

const logger = createLogger('ShopProductLookup');

export async function lookupShopProducts(
  read: StorefrontCatalogReadPort,
  ids: string[],
  priceQuery: { currencyCode?: string; countryCode: string },
  fallbackCurrency: string,
): Promise<ShopProductDto[]> {
  const gate = pLimit(PRODUCT_LOOKUP_CONCURRENCY);
  const views = await Promise.all(ids.map((id) => gate(() => read.getByRef(id, priceQuery).catch(() => null))));
  return views
    .filter((v): v is NonNullable<typeof v> => v !== null)
    .map((view) => toShopProductDto(view, fallbackCurrency));
}

export function collectLiveSelectionProductIds(data: unknown): string[] {
  const ids = new Set<string>();
  const visit = (node: unknown) => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (typeof record.type === 'string' && LIVE_SELECTION_COMPONENTS.has(record.type)) {
      const props = record.props as { selectedItems?: Parameters<typeof normalizeSelection>[0] } | undefined;
      for (const item of normalizeSelection(props?.selectedItems).items) {
        if (item.productId) ids.add(item.productId);
      }
    }
    Object.values(record).forEach(visit);
  };
  visit(data);
  return [...ids];
}

// Never throws and never blocks the page for long: on failure or timeout the island falls back
// to its own client-side lookup.
export async function resolveLiveProductsSeed(puckData: unknown, currency: string | null): Promise<LiveProductsSeed | null> {
  if (!currency) return null;
  const productIds = collectLiveSelectionProductIds(puckData).slice(0, MAX_PRODUCT_IDS);
  if (productIds.length === 0) return null;
  const lookup = (async () => {
    const { countryCode } = await marketForCurrency(currency, readSellingMarkets);
    const read = await makeLiveStorefrontCatalogReadSide({ countryCode });
    const products = await lookupShopProducts(read, productIds, { currencyCode: currency, countryCode }, currency);
    return { currency, productIds, products };
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), SEED_TIMEOUT_MS);
  });
  try {
    const seed = await Promise.race([lookup, timeout]);
    if (!seed) logger.warn('Live product seed timed out', { productIds });
    return seed;
  } catch (error) {
    logger.warn('Live product seed failed', { error, productIds });
    return null;
  } finally {
    clearTimeout(timer);
  }
}
