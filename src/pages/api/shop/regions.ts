import { defineRoute } from '@/lib/api/define-route';
import { makeCommerceGatewayReadSide, readSellingMarkets } from '@/composition/make-commerce-gateway';
import { checkoutMarket, sellableMarkets } from '@/composition/checkout-market';
import { createLogger } from '@/lib/logger';
import type { ShopRegionDto, ShopRegionListDto } from '@/contracts/shop';

const logger = createLogger('ShopRegions');

// Regions are cosmetic: the storefront only needs a currency selector. Each region maps 1:1 to a
// currency code (id == currencyCode): the configured default first, then every backend market a
// page can sell in. This is the same list marketForCurrency accepts, so a listed currency never 400s.
function toRegion(currencyCode: string): ShopRegionDto {
  return { id: currencyCode, name: currencyCode, currencyCode, countries: [] };
}

async function sellableCurrencies(): Promise<string[]> {
  try {
    return (await sellableMarkets(readSellingMarkets)).map((m) => m.currencyCode);
  } catch (error) {
    logger.warn('Backend markets unavailable, listing the default currency only', { error });
    return [checkoutMarket().currencyCode.toUpperCase()];
  }
}

export const GET = defineRoute('GET /api/shop/regions', {}, async (): Promise<ShopRegionListDto> => {
  const codes = await sellableCurrencies();
  const regions = codes.map(toRegion);

  let supportsMultiCurrency = codes.length > 1;
  try {
    const port = await makeCommerceGatewayReadSide();
    const profile = await port.describeCapabilities();
    supportsMultiCurrency = profile.upstreamFlags().supportsMultiCurrency;
  } catch {
    // backend not configured / unavailable; fall back to the currency-count heuristic
  }

  return { regions, supportsMultiCurrency };
});
