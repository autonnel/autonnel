import { hasCentMinorUnit } from '@/lib/i18n/page-currencies';
import { getRuntimeEnv } from '@/lib/runtime/env';
import type { SellingMarket } from '@/modules/commerce-gateway/application/ports/outbound';
import type { Purchasable } from '@/modules/commerce-gateway/domain/value-objects/purchasable';

export interface CheckoutMarket {
  countryCode: string;
  currencyCode: string;
}

export type SellingMarketsReader = () => Promise<SellingMarket[] | null>;

// The market the checkout cart is priced in. Anything shown to the buyer before the cart
// (e.g. preselected rows) must use the same market or the displayed price drifts from the charge.
export function checkoutMarket(env: Record<string, unknown> = getRuntimeEnv()): CheckoutMarket {
  return {
    countryCode: (env.DEFAULT_COUNTRY as string | undefined) ?? 'US',
    currencyCode: (env.DEFAULT_CURRENCY as string | undefined) ?? 'USD',
  };
}

export class UnsupportedCurrencyError extends Error {
  constructor(currencyCode: string) {
    const reason = hasCentMinorUnit(currencyCode)
      ? 'Enable it in your commerce backend.'
      : 'Only currencies with two decimal places are supported.';
    super(`Unsupported checkout currency: ${currencyCode}. ${reason}`);
    this.name = 'UnsupportedCurrencyError';
  }
}

// Default market first, then every backend market a page can sell in.
export async function sellableMarkets(
  readMarkets: SellingMarketsReader,
  env: Record<string, unknown> = getRuntimeEnv(),
): Promise<CheckoutMarket[]> {
  const defaultMarket = checkoutMarket(env);
  const markets = [defaultMarket];
  const seen = new Set([defaultMarket.currencyCode.toUpperCase()]);
  for (const m of (await readMarkets()) ?? []) {
    const code = m.currencyCode.toUpperCase();
    if (seen.has(code) || !hasCentMinorUnit(code)) continue;
    seen.add(code);
    markets.push({ countryCode: m.countryCode.toUpperCase(), currencyCode: code });
  }
  return markets;
}

export async function marketForCurrency(
  currencyCode: string | null | undefined,
  readMarkets: SellingMarketsReader,
  env: Record<string, unknown> = getRuntimeEnv(),
): Promise<CheckoutMarket> {
  const code = currencyCode?.toUpperCase();
  const defaultMarket = checkoutMarket(env);
  if (!code || code === defaultMarket.currencyCode.toUpperCase()) return defaultMarket;
  const market = (await sellableMarkets(readMarkets, env)).find((m) => m.currencyCode === code);
  if (!market) throw new UnsupportedCurrencyError(code);
  return market;
}

// Sell unless inventory is explicitly unavailable; "unknown"/stale inventory stays purchasable
// (matches the storefront product display).
export function isSellablePurchasable(p: Purchasable | undefined): p is Purchasable & { price: NonNullable<Purchasable['price']> } {
  return !!p && p.sellability.verdict !== 'unavailable' && !!p.price;
}
