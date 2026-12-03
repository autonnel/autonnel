import React from 'react';
import { usePageCurrency } from './LanguageContext';
import { injectedCheckoutCurrency } from '@/lib/storefront/checkout-currency';
import type { ShopProductDto } from '@/contracts/shop';

// True only where the page is served to buyers (island SSR and hydration); the editor and
// draft preview keep rendering the prices stored at edit time.
const LivePricingContext = React.createContext(false);

export const LivePricingProvider = LivePricingContext.Provider;

export function useLivePricing(): boolean {
  return React.useContext(LivePricingContext);
}

// Live products the server already looked up for this page render, so islands show priced
// products without waiting for a client round trip. productIds lists every id that was
// requested, so a product missing from `products` is known to be unavailable.
export interface LiveProductsSeed {
  currency: string;
  productIds: string[];
  products: ShopProductDto[];
}

export const LIVE_PRODUCTS_GLOBAL = '__AUTONNEL_LIVE_PRODUCTS__';

const LiveProductsSeedContext = React.createContext<LiveProductsSeed | null>(null);

export const LiveProductsSeedProvider = LiveProductsSeedContext.Provider;

export function useLiveProductsSeed(): LiveProductsSeed | null {
  const fromContext = React.useContext(LiveProductsSeedContext);
  if (fromContext) return fromContext;
  if (typeof window === 'undefined') return null;
  return ((window as unknown as Record<string, unknown>)[LIVE_PRODUCTS_GLOBAL] as LiveProductsSeed | undefined) ?? null;
}

export function useCheckoutCurrency(): string {
  const pageCurrency = usePageCurrency();
  const seed = React.useContext(LiveProductsSeedContext);
  return (injectedCheckoutCurrency() || seed?.currency || pageCurrency).toUpperCase();
}
