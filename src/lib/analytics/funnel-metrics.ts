export type CountMap = Record<string, number>;

// Funnel-stage counters shared by the Page data table (core) and Ad Journey (plugin).
// Visitor counts are unique visitors; money is minor units of the table's currency.
export interface FunnelMetrics {
  lp1: number;
  lp2: number;
  // RP CTR denominator: LP1 of the funnels that have a second landing page.
  lp2Base: number;
  // PC CTR denominator: LP2 for two-page funnels, LP1 otherwise.
  pcBase: number;
  checkout: number;
  prodSel: number;
  uclick: number;
  uclickByMethod: CountMap;
  // Visitors who started a sale.
  orders: number;
  orderCountries: CountMap;
  paid: number;
  paidByMethod: CountMap;
  // country -> method -> paid sales
  paidCountries: Record<string, CountMap>;
  upsellSales: number;
  // 1-based upsell step -> paid sales that took it
  upsellByIndex: CountMap;
  revenue: number;
}

export interface AdMetrics {
  spend: number | null;
  impressions: number | null;
  linkClicks: number | null;
  users: number;
}

export type MetricsRowData = FunnelMetrics & Partial<AdMetrics> & { extra?: Record<string, number> };

export const UNKNOWN_COUNTRY = 'ZZ';

export function emptyFunnelMetrics(): FunnelMetrics {
  return {
    lp1: 0, lp2: 0, lp2Base: 0, pcBase: 0, checkout: 0, prodSel: 0,
    uclick: 0, uclickByMethod: {},
    orders: 0, orderCountries: {},
    paid: 0, paidByMethod: {}, paidCountries: {},
    upsellSales: 0, upsellByIndex: {},
    revenue: 0,
  };
}

const SCALARS = ['lp1', 'lp2', 'lp2Base', 'pcBase', 'checkout', 'prodSel', 'uclick', 'orders', 'paid', 'upsellSales', 'revenue'] as const;

export function addCounts(target: CountMap, source: CountMap, weight = 1): void {
  for (const [key, value] of Object.entries(source)) target[key] = (target[key] ?? 0) + value * weight;
}

export function addFunnelMetrics(target: FunnelMetrics, source: FunnelMetrics, weight = 1): FunnelMetrics {
  for (const key of SCALARS) target[key] += source[key] * weight;
  addCounts(target.uclickByMethod, source.uclickByMethod, weight);
  addCounts(target.orderCountries, source.orderCountries, weight);
  addCounts(target.paidByMethod, source.paidByMethod, weight);
  addCounts(target.upsellByIndex, source.upsellByIndex, weight);
  for (const [country, methods] of Object.entries(source.paidCountries)) {
    addCounts((target.paidCountries[country] ??= {}), methods, weight);
  }
  return target;
}

export function sumFunnelMetrics(items: Iterable<FunnelMetrics>): FunnelMetrics {
  const total = emptyFunnelMetrics();
  for (const item of items) addFunnelMetrics(total, item);
  return total;
}

export function bump(map: CountMap, key: string, by = 1): void {
  map[key] = (map[key] ?? 0) + by;
}

export function countryKey(value: unknown): string {
  return typeof value === 'string' && /^[A-Za-z]{2}$/.test(value.trim()) ? value.trim().toUpperCase() : UNKNOWN_COUNTRY;
}
