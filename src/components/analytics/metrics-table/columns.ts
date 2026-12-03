import { compareMethods, OTHER_METHOD, paymentMethodLabel } from '@/lib/analytics/payment-methods';
import { UNKNOWN_COUNTRY, type CountMap, type MetricsRowData } from '@/lib/analytics/funnel-metrics';

export type Band = 'platform' | 'seam' | 'funnel' | 'result';
export type GroupId = 'uclick' | 'upsell' | 'paid' | 'rate';
export type TableMode = 'page' | 'ad';

export const BAND_LABEL: Record<Band, string> = {
  platform: 'Ad platform',
  seam: 'Seam',
  funnel: 'Funnel',
  result: 'Result',
};

export interface CountryLine {
  code: string;
  name: string;
  count: number;
}

export interface CellValue {
  text: string;
  sub?: string;
  // Ratio above 100%, kept as-is so it can be investigated.
  flag?: boolean;
  countries?: { title: string; lines: CountryLine[]; total: number };
}

export interface Column {
  id: string;
  band: Band;
  header: string;
  subHeader?: string;
  hint?: string;
  toggle?: GroupId;
  value: (d: MetricsRowData) => CellValue;
}

export interface ColumnContext {
  mode: TableMode;
  currency: string;
  open: ReadonlySet<GroupId>;
  methods: string[];
  upsells: string[];
}

const DASH = '-';
const counts = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const regionNames = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    return null;
  }
})();

export function formatCount(n: number | null | undefined): string {
  return n === null || n === undefined ? DASH : counts.format(Math.round(n));
}

export function formatRate(a: number, b: number | null | undefined): string {
  return b ? `${((a / b) * 100).toFixed(1)}%` : DASH;
}

function minorDigits(currency: string): number {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

export function formatMinor(minor: number | null | undefined, currency: string): string {
  if (minor === null || minor === undefined) return DASH;
  const digits = minorDigits(currency);
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits })
      .format(minor / 10 ** digits);
  } catch {
    return `${(minor / 10 ** digits).toFixed(digits)} ${currency}`;
  }
}

function countryName(code: string): string {
  if (code === UNKNOWN_COUNTRY) return 'Unknown';
  return regionNames?.of(code) ?? code;
}

function sumOf(map: CountMap): number {
  return Object.values(map).reduce((a, b) => a + b, 0);
}

// Clicks or sales recorded without a method (older data, affiliate gaps) so the expanded columns add up.
export function methodValue(total: number, byMethod: CountMap, method: string): number {
  if (method !== OTHER_METHOD) return byMethod[method] ?? 0;
  return Math.max(0, total - sumOf(byMethod));
}

function countryCell(title: string, map: CountMap, total: number): CellValue {
  const lines = Object.entries(map)
    .filter(([, n]) => n > 0)
    .map(([code, count]) => ({ code, name: countryName(code), count }))
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
  return { text: formatCount(total), countries: { title, lines, total } };
}

function paidCountries(d: MetricsRowData, method: string | null): CountMap {
  const out: CountMap = {};
  for (const [country, byMethod] of Object.entries(d.paidCountries)) {
    out[country] = method === null ? sumOf(byMethod) : method === OTHER_METHOD ? 0 : byMethod[method] ?? 0;
  }
  return out;
}

function ratio(a: number, b: number): CellValue {
  return { text: formatRate(a, b), flag: b > 0 && a > b };
}

// Methods and upsell steps that appear anywhere in the table, in a stable order.
export function presentKeys(rows: MetricsRowData[]): { methods: string[]; upsells: string[] } {
  const methods = new Set<string>();
  const upsells = new Set<string>();
  for (const d of rows) {
    for (const [k, v] of Object.entries(d.uclickByMethod)) if (v > 0) methods.add(k);
    for (const [k, v] of Object.entries(d.paidByMethod)) if (v > 0) methods.add(k);
    for (const [k, v] of Object.entries(d.upsellByIndex)) if (v > 0) upsells.add(k);
    if (methodValue(d.uclick, d.uclickByMethod, OTHER_METHOD) > 0.5 || methodValue(d.paid, d.paidByMethod, OTHER_METHOD) > 0.5) {
      methods.add(OTHER_METHOD);
    }
  }
  return {
    methods: [...methods].sort(compareMethods),
    upsells: [...upsells].sort((a, b) => Number(a) - Number(b)),
  };
}

function funnelColumns(ctx: ColumnContext, band: Band): Column[] {
  const cols: Column[] = [
    { id: 'lp1', band, header: 'LP1 UV', value: (d) => ({ text: formatCount(d.lp1) }) },
    {
      id: 'lp2', band, header: 'LP2 UV', subHeader: 'RP CTR', hint: 'Last landing page; RP CTR = LP2 / LP1 for funnels with two landing pages',
      value: (d) => (d.lp2Base > 0 ? { text: formatCount(d.lp2), sub: formatRate(d.lp2, d.lp2Base) } : { text: DASH, sub: DASH }),
    },
    {
      id: 'checkout', band, header: 'Checkout UV', subHeader: 'PC CTR', hint: 'PC CTR = Checkout / (LP2, or LP1 for one-page funnels)',
      value: (d) => ({ text: formatCount(d.checkout), sub: formatRate(d.checkout, d.pcBase) }),
    },
    { id: 'prodSel', band, header: 'Prod Sel', hint: 'Visitors who picked a product themselves on checkout', value: (d) => ({ text: formatCount(d.prodSel) }) },
    {
      id: 'uclick', band, header: 'Uclick', subHeader: 'Uclick Rate', toggle: 'uclick', hint: 'Visitors who clicked a payment button; rate = Uclick / Checkout',
      value: (d) => ({ text: formatCount(d.uclick), sub: formatRate(d.uclick, d.checkout) }),
    },
  ];
  if (ctx.open.has('uclick')) {
    for (const m of ctx.methods) {
      cols.push({ id: `uclick:${m}`, band, header: paymentMethodLabel(m), subHeader: 'Uclick', value: (d) => ({ text: formatCount(methodValue(d.uclick, d.uclickByMethod, m)) }) });
    }
  }
  return cols;
}

function upsellColumns(ctx: ColumnContext, band: Band): Column[] {
  const cols: Column[] = [
    { id: 'upsell', band, header: 'Upsell ATO', toggle: 'upsell', hint: 'Paid sales that took at least one upsell', value: (d) => ({ text: formatCount(d.upsellSales) }) },
  ];
  if (ctx.open.has('upsell')) {
    for (const k of ctx.upsells) {
      cols.push({ id: `upsell:${k}`, band, header: `Upsell ${k}`, value: (d) => ({ text: formatCount(d.upsellByIndex[k] ?? 0) }) });
    }
  }
  return cols;
}

function resultColumns(ctx: ColumnContext): Column[] {
  const band: Band = 'result';
  const cols: Column[] = [
    {
      id: 'orders', band, header: 'Order', hint: 'Visitors who started a sale; hover for buyer countries',
      value: (d) => countryCell('Order by buyer country', d.orderCountries, d.orders),
    },
    {
      id: 'paid', band, header: 'Paid', toggle: 'paid', hint: 'Paid sales; hover for buyer countries',
      value: (d) => countryCell('Paid by buyer country', paidCountries(d, null), d.paid),
    },
  ];
  if (ctx.open.has('paid')) {
    for (const m of ctx.methods) {
      cols.push({
        id: `paid:${m}`, band, header: paymentMethodLabel(m), subHeader: 'Paid',
        value: (d) => {
          const value = methodValue(d.paid, d.paidByMethod, m);
          return m === OTHER_METHOD ? { text: formatCount(value) } : countryCell(`Paid · ${paymentMethodLabel(m)}`, paidCountries(d, m), value);
        },
      });
    }
  }
  cols.push({ id: 'rate', band, header: 'Pay success', toggle: 'rate', hint: 'Paid / Uclick', value: (d) => ratio(d.paid, d.uclick) });
  if (ctx.open.has('rate')) {
    for (const m of ctx.methods) {
      cols.push({
        id: `rate:${m}`, band, header: paymentMethodLabel(m), subHeader: 'Pay success',
        value: (d) => ratio(methodValue(d.paid, d.paidByMethod, m), methodValue(d.uclick, d.uclickByMethod, m)),
      });
    }
  }
  return cols;
}

function moneyColumns(ctx: ColumnContext): Column[] {
  const band: Band = 'result';
  const money = (n: number | null | undefined) => formatMinor(n, ctx.currency);
  const cols: Column[] = [{ id: 'revenue', band, header: 'Revenue', value: (d) => ({ text: money(d.revenue) }) }];
  if (ctx.mode === 'page') return cols;
  cols.push(
    { id: 'aov', band, header: 'AOV', hint: 'Revenue / Paid', value: (d) => ({ text: d.paid ? money(d.revenue / d.paid) : DASH }) },
    { id: 'cpa', band, header: 'CPA', hint: 'Spend / Paid', value: (d) => ({ text: d.spend !== null && d.spend !== undefined && d.paid ? money(d.spend / d.paid) : DASH }) },
    { id: 'roas', band, header: 'ROAS', hint: 'Revenue / Spend', value: (d) => ({ text: d.spend ? (d.revenue / d.spend).toFixed(2) : DASH }) },
  );
  return cols;
}

export function adColumns(ctx: ColumnContext): Column[] {
  const money = (n: number | null | undefined) => formatMinor(n, ctx.currency);
  const platform: Band = 'platform';
  const seam: Band = 'seam';
  return [
    { id: 'spend', band: platform, header: 'Spend', value: (d) => ({ text: money(d.spend) }) },
    { id: 'cpm', band: platform, header: 'CPM', value: (d) => ({ text: d.spend !== null && d.spend !== undefined && d.impressions ? money((d.spend / d.impressions) * 1000) : DASH }) },
    { id: 'ctr', band: platform, header: 'Link CTR', value: (d) => ({ text: d.linkClicks !== null && d.linkClicks !== undefined ? formatRate(d.linkClicks, d.impressions) : DASH }) },
    { id: 'cpc', band: platform, header: 'Link CPC', value: (d) => ({ text: d.spend !== null && d.spend !== undefined && d.linkClicks ? money(d.spend / d.linkClicks) : DASH }) },
    { id: 'clicks', band: platform, header: 'Link Clicks', value: (d) => ({ text: formatCount(d.linkClicks) }) },
    { id: 'lp1PerClick', band: seam, header: 'LP1/Click', hint: 'LP1 UV / Link Clicks', value: (d) => ({ text: formatRate(d.lp1, d.linkClicks) }) },
    { id: 'users', band: seam, header: 'Users', hint: 'Real visitors who arrived from the ad', value: (d) => ({ text: formatCount(d.users) }) },
  ];
}

export function buildColumns(ctx: ColumnContext): Column[] {
  if (ctx.mode === 'ad') {
    return [...adColumns(ctx), ...funnelColumns(ctx, 'funnel'), ...upsellColumns(ctx, 'funnel'), ...resultColumns(ctx), ...moneyColumns(ctx)];
  }
  return [...funnelColumns(ctx, 'funnel'), ...resultColumns(ctx), ...upsellColumns(ctx, 'result'), ...moneyColumns(ctx)];
}
