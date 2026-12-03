import { convertDateRangeToUtc } from '@/lib/utils';
import { DEFAULT_TIMEZONE } from '@/lib/constants/timezone';
import { DB_TO_FUNNEL_PAGE_TYPE } from '@/components/funnel/types';
import { sumByCurrency, type CurrencyAmount } from './currency-totals';

export type Tone = 'ok' | 'warn' | 'bad' | 'muted' | 'default';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export type AnalyticsRange = '24h' | '7d' | '30d' | 'custom';

export interface AnalyticsWindow {
  range: AnalyticsRange;
  tz: string;
  start: Date;
  end: Date;
  prevStart: Date;
  prevEnd: Date;
  bucketCount: number;
  bucketMs: number;
  label: string;
  shortLabel: string;
  startDateStr: string;
  endDateStr: string;
}

const PRESET_DAYS: Record<'24h' | '7d' | '30d', number> = { '24h': 1, '7d': 7, '30d': 30 };

function isValidDateStr(s: string | null | undefined): s is string {
  return !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(new Date(`${s}T00:00:00Z`).getTime());
}

export function isoDateInTz(date: Date, tz: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

// Resolve the dashboard time window from query params: explicit start+end dates (calendar range in the
// chosen timezone) take precedence over a preset (24h/7d/30d rolling window ending now). prevStart/prevEnd
// is the equal-length window immediately before, used for the period-over-period deltas.
export function resolveAnalyticsWindow(input: {
  range?: string | null;
  start?: string | null;
  end?: string | null;
  tz?: string | null;
  now?: Date;
}): AnalyticsWindow {
  const now = input.now ?? new Date();
  const tz = input.tz || DEFAULT_TIMEZONE;

  if (isValidDateStr(input.start) && isValidDateStr(input.end)) {
    const { startDate, endDate } = convertDateRangeToUtc(input.start, input.end, tz);
    const start = startDate;
    const end = endDate.getTime() >= startDate.getTime() ? endDate : new Date(startDate.getTime() + DAY_MS);
    const durationMs = Math.max(HOUR_MS, end.getTime() - start.getTime());
    const daily = durationMs > 2 * DAY_MS;
    const bucketMs = daily ? DAY_MS : HOUR_MS;
    const bucketCount = Math.min(daily ? 92 : 48, Math.max(1, Math.ceil(durationMs / bucketMs)));
    return {
      range: 'custom',
      tz,
      start,
      end,
      prevStart: new Date(start.getTime() - durationMs),
      prevEnd: start,
      bucketCount,
      bucketMs,
      label: `${input.start} – ${input.end}`,
      shortLabel: 'custom range',
      startDateStr: input.start,
      endDateStr: input.end,
    };
  }

  const range: '24h' | '7d' | '30d' = input.range === '7d' || input.range === '30d' ? input.range : '24h';
  const days = PRESET_DAYS[range];
  const start = new Date(now.getTime() - days * DAY_MS);
  const bucketMs = range === '24h' ? HOUR_MS : DAY_MS;
  const bucketCount = range === '24h' ? 24 : days;
  const label = range === '24h' ? 'last 24 hours' : range === '7d' ? 'last 7 days' : 'last 30 days';
  return {
    range,
    tz,
    start,
    end: now,
    prevStart: new Date(start.getTime() - days * DAY_MS),
    prevEnd: start,
    bucketCount,
    bucketMs,
    label,
    shortLabel: range,
    startDateStr: isoDateInTz(start, tz),
    endDateStr: isoDateInTz(now, tz),
  };
}

// Used by the funnel-level Ad Performance panel so it shares the exact same window as
// FunnelAnalyticsTab's own range picker (startDate/endDate query params) instead of a window
// computed independently of it -- a hardcoded fixed window would silently disagree with every
// other number on the page whenever the picker's range changes. Falls back to a 7-day window (not
// resolveAnalyticsWindow's own 24h default, too tight for ad spend review) only when the tab has
// not set an explicit range yet.
export function resolveFunnelAdWindow(input: {
  startDate?: string | null;
  endDate?: string | null;
  timezone?: string | null;
}): AnalyticsWindow {
  return resolveAnalyticsWindow({
    start: input.startDate || null,
    end: input.endDate || null,
    range: '7d',
    tz: input.timezone,
  });
}

export interface AnalyticsKpi {
  visits24h: number;
  visitsPrev24h: number;
  conversionRate24h: number;
  conversionRatePrev24h: number;
  orders24h: number;
  ordersPrev24h: number;
  revenue24h: number;
  revenuePrev24h: number;
}

export interface AggregateAnalyticsInput {
  visits: Array<{ createdAt: Date | string }>;
  orders: Array<{ paidAt: Date | string | null; status?: string; totalUSD?: number | string | null }>;
  now?: Date;
  window?: { start: number; end: number; prevStart: number; prevEnd: number };
}

export function aggregateAnalyticsKpi(input: AggregateAnalyticsInput): AnalyticsKpi {
  const now = input.now ?? new Date();
  const w = input.window ?? {
    start: now.getTime() - DAY_MS,
    end: now.getTime(),
    prevStart: now.getTime() - 2 * DAY_MS,
    prevEnd: now.getTime() - DAY_MS,
  };

  let visits24 = 0;
  let visitsPrev = 0;
  for (const v of input.visits) {
    const ts = typeof v.createdAt === 'string' ? new Date(v.createdAt).getTime() : v.createdAt.getTime();
    if (ts >= w.start && ts <= w.end) visits24++;
    else if (ts >= w.prevStart && ts < w.prevEnd) visitsPrev++;
  }

  let orders24 = 0;
  let ordersPrev = 0;
  let revenue24 = 0;
  let revenuePrev = 0;
  for (const o of input.orders) {
    if (!o.paidAt) continue;
    const ts = typeof o.paidAt === 'string' ? new Date(o.paidAt).getTime() : o.paidAt.getTime();
    const amt = o.totalUSD == null ? 0 : (typeof o.totalUSD === 'string' ? parseFloat(o.totalUSD) : o.totalUSD);
    const safeAmt = isFinite(amt) ? amt : 0;
    if (ts >= w.start && ts <= w.end) {
      orders24++;
      revenue24 += safeAmt;
    } else if (ts >= w.prevStart && ts < w.prevEnd) {
      ordersPrev++;
      revenuePrev += safeAmt;
    }
  }

  return {
    visits24h: visits24,
    visitsPrev24h: visitsPrev,
    orders24h: orders24,
    ordersPrev24h: ordersPrev,
    revenue24h: revenue24,
    revenuePrev24h: revenuePrev,
    conversionRate24h: conversionRate(orders24, visits24),
    conversionRatePrev24h: conversionRate(ordersPrev, visitsPrev),
  };
}

export function conversionRate(orders: number, visits: number): number {
  if (visits <= 0) return 0;
  return (orders / visits) * 100;
}

export interface FunnelStepInput {
  visits: Array<{ pageType: string | null; eventType?: string | null }>;
  customEvents?: Array<{ pageType: string | null; name: string; visitors: number }>;
}

export interface FunnelStepEventRow {
  name: string;
  visitors: number;
  sharePct: number;
}

export interface FunnelStepRow {
  key: string;
  label: string;
  count: number;
  dropRate: number;
  events: FunnelStepEventRow[];
}

export const MAX_EVENTS_PER_STEP = 8;

const STEP_DEFS: Array<{ key: string; label: string; matchPageType: string[]; matchEventType?: string[] }> = [
  { key: 'lp1',       label: 'LP1 (Landing)',  matchPageType: ['LANDING', 'LP1', 'lp1', 'landing'] },
  { key: 'lp2',       label: 'LP2',            matchPageType: ['LP2', 'lp2'] },
  { key: 'lp3',       label: 'LP3',            matchPageType: ['LP3', 'lp3'] },
  { key: 'checkout',  label: 'Checkout',       matchPageType: ['CHECKOUT', 'checkout'] },
  { key: 'upsell',    label: 'Upsell',         matchPageType: ['UPSELL', 'upsell', 'UPSELL1', 'UPSELL2', 'UPSELL3'] },
  { key: 'thankyou',  label: 'Thank you',      matchPageType: ['THANKYOU', 'thankyou'] },
];

// DB page types (Page.type / raw stepId) whose mapped funnel role is matched by some STEP_DEFS
// entry, i.e. rows loadFunnelSteps can actually render (an ERROR page or an unmapped stepId
// cannot). Derived from STEP_DEFS and DB_TO_FUNNEL_PAGE_TYPE so this set can never drift from
// funnelRoleOf's mapping - do not hardcode a second copy of this list anywhere else.
export const RENDERABLE_STEP_DB_TYPES: string[] = (() => {
  const renderableRoles = new Set(STEP_DEFS.flatMap((def) => def.matchPageType));
  return Object.entries(DB_TO_FUNNEL_PAGE_TYPE)
    .filter(([, role]) => renderableRoles.has(role))
    .map(([dbType]) => dbType);
})();

// dropEmpty hides steps with no page views (e.g. unused LP2/LP3 template slots) and recomputes drop
// rates over only the visible steps, so the remaining percentages stay relative to the prior shown step.
export function aggregateFunnelSteps(input: FunnelStepInput, opts: { dropEmpty?: boolean } = {}): FunnelStepRow[] {
  const counts = new Map<string, number>();
  for (const def of STEP_DEFS) counts.set(def.key, 0);

  for (const v of input.visits) {
    const t = (v.pageType || '').toString();
    if (!t) continue;
    for (const def of STEP_DEFS) {
      if (def.matchPageType.includes(t)) {
        counts.set(def.key, (counts.get(def.key) ?? 0) + 1);
        break;
      }
    }
  }

  // Keyed by (step key, name) rather than pushed into a list: two differently-cased stepId
  // spellings (e.g. "custom" and "CUSTOM") both resolve to the same step here, and without
  // merging they would render the same event name twice. Visitor counts are summed, which can
  // slightly over-count a visitor present under both spellings - the same tradeoff the page-view
  // path above already makes.
  const eventsByStep = new Map<string, Map<string, number>>();
  for (const e of input.customEvents ?? []) {
    const t = (e.pageType || '').toString();
    if (!t) continue;
    const def = STEP_DEFS.find((d) => d.matchPageType.includes(t));
    if (!def) continue;
    const byName = eventsByStep.get(def.key) ?? new Map<string, number>();
    byName.set(e.name, (byName.get(e.name) ?? 0) + e.visitors);
    eventsByStep.set(def.key, byName);
  }

  const defs = opts.dropEmpty ? STEP_DEFS.filter((def) => (counts.get(def.key) ?? 0) > 0) : STEP_DEFS;

  const rows: FunnelStepRow[] = [];
  let prev: number | null = null;
  for (const def of defs) {
    const c = counts.get(def.key) ?? 0;
    let drop = 0;
    if (prev !== null && prev > 0) drop = Math.max(0, ((prev - c) / prev) * 100);
    const events = Array.from(eventsByStep.get(def.key) ?? new Map<string, number>(), ([name, visitors]) => ({
      name,
      visitors,
    }))
      .sort((a, b) => b.visitors - a.visitors)
      .slice(0, MAX_EVENTS_PER_STEP)
      .map((e) => ({ ...e, sharePct: c > 0 ? (e.visitors / c) * 100 : 0 }));
    rows.push({ key: def.key, label: def.label, count: c, dropRate: drop, events });
    prev = c;
  }
  return rows;
}

export interface MethodStatsInput {
  orders: Array<{
    paymentMethod: string | null;
    status: string;
    totalUSD?: number | string | null;
  }>;
}

export interface MethodStatsRow {
  method: string;
  label: string;
  submits: number;
  successes: number;
  failures: number;
  successRate: number;
  revenue: number;
}

const METHOD_LABELS: Record<string, string> = {
  paypal: 'PayPal',
  card:   'Card (Stripe)',
  stripe: 'Stripe',
};

export function aggregateMethodStats(input: MethodStatsInput): MethodStatsRow[] {
  const map = new Map<string, MethodStatsRow>();
  for (const o of input.orders) {
    const key = (o.paymentMethod || 'other').toLowerCase();
    let row = map.get(key);
    if (!row) {
      row = {
        method: key,
        label: METHOD_LABELS[key] || key.charAt(0).toUpperCase() + key.slice(1),
        submits: 0,
        successes: 0,
        failures: 0,
        successRate: 0,
        revenue: 0,
      };
      map.set(key, row);
    }
    row.submits++;
    if (o.status === 'PAID' || o.status === 'SHIPPED' || o.status === 'DELIVERED') {
      row.successes++;
      const amt = o.totalUSD == null ? 0 : (typeof o.totalUSD === 'string' ? parseFloat(o.totalUSD) : o.totalUSD);
      if (isFinite(amt)) row.revenue += amt;
    } else if (o.status === 'CANCELLED' || o.status === 'FAILED') {
      row.failures++;
    }
  }
  for (const row of map.values()) {
    row.successRate = row.submits > 0 ? (row.successes / row.submits) * 100 : 0;
  }
  return Array.from(map.values()).sort((a, b) => b.submits - a.submits);
}

export interface TrafficSourceInput {
  visits: Array<{ trafficSource?: string | null; urlParams?: Record<string, any> | null }>;
  orders: Array<{ trafficSource?: string | null; totalUSD?: number | string | null; currency?: string | null; status: string }>;
}

export interface TrafficSourceRow {
  source: string;
  label: string;
  visits: number;
  orders: number;
  revenue: CurrencyAmount[];
}

const SOURCE_LABELS: Record<string, string> = {
  FACEBOOK:    'Facebook',
  TIKTOK:      'TikTok',
  GOOGLE_ADS:  'Google Ads',
  GOOGLE:      'Google',
  BING_ADS:    'Bing Ads',
  ORGANIC:     'Organic',
  DIRECT:      'Direct',
  UNKNOWN:     'Unknown',
};

export function trafficSourceLabel(source: string): string {
  return SOURCE_LABELS[source] || source;
}

export function deriveTrafficSource(
  trafficSource: string | null | undefined,
  urlParams: Record<string, any> | null | undefined,
): string {
  if (trafficSource && trafficSource.length > 0) return trafficSource.toUpperCase();
  if (urlParams) {
    if (urlParams.fbclid) return 'FACEBOOK';
    if (urlParams.ttclid) return 'TIKTOK';
    if (urlParams.gclid) return 'GOOGLE_ADS';
    if (urlParams.msclkid) return 'BING_ADS';
    if (urlParams.utm_source) return String(urlParams.utm_source).toUpperCase();
  }
  return 'UNKNOWN';
}

export function aggregateTrafficSources(input: TrafficSourceInput): TrafficSourceRow[] {
  const map = new Map<string, TrafficSourceRow>();
  const paidBySource = new Map<string, Array<{ currency?: string | null; amount: number }>>();
  function ensure(src: string): TrafficSourceRow {
    let r = map.get(src);
    if (!r) {
      r = { source: src, label: SOURCE_LABELS[src] || src, visits: 0, orders: 0, revenue: [] };
      map.set(src, r);
    }
    return r;
  }
  for (const v of input.visits) {
    const src = deriveTrafficSource(v.trafficSource ?? null, v.urlParams ?? null);
    ensure(src).visits++;
  }
  for (const o of input.orders) {
    if (o.status !== 'PAID' && o.status !== 'SHIPPED' && o.status !== 'DELIVERED') continue;
    const src = deriveTrafficSource(o.trafficSource ?? null, null);
    const r = ensure(src);
    r.orders++;
    const amt = o.totalUSD == null ? 0 : (typeof o.totalUSD === 'string' ? parseFloat(o.totalUSD) : o.totalUSD);
    const paid = paidBySource.get(src) ?? [];
    paid.push({ currency: o.currency, amount: amt });
    paidBySource.set(src, paid);
  }
  for (const [src, paid] of paidBySource) {
    ensure(src).revenue = sumByCurrency(paid, (p) => p.currency, (p) => p.amount);
  }
  return Array.from(map.values()).sort((a, b) => b.visits - a.visits);
}

export function statusBadgeClasses(tone: Tone): string {
  switch (tone) {
    case 'ok':   return 'bg-ds-okBg border-ds-okBorder text-ds-okText';
    case 'warn': return 'bg-ds-warnBg border-ds-warnBorder text-ds-warnText';
    case 'bad':  return 'bg-ds-badBg border-ds-badBorder text-ds-badText';
    case 'muted': return 'bg-ds-surface2 border-ds-line text-ds-muted';
    default:     return 'bg-ds-surface2 border-ds-line text-ds-slate';
  }
}

export function formatPercent(pct: number, fractionDigits = 2): string {
  if (!isFinite(pct)) return '0.00%';
  return `${pct.toFixed(fractionDigits)}%`;
}

export function formatMoney(amount: number | string | null | undefined, currency = 'USD'): string {
  const n = typeof amount === 'string' ? parseFloat(amount) : (amount ?? 0);
  if (!isFinite(n)) return '$0.00';
  const fixed = n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  if (currency === 'USD') return `$${fixed}`;
  return `${fixed} ${currency}`;
}

// The "Click ID & non-DC only" checkbox posts a hidden clid=0 followed by clid=1 when ticked, so a missing
// param (first visit, links from elsewhere) keeps the default of on.
export function parseClickIdOnly(params: URLSearchParams): boolean {
  const values = params.getAll('clid');
  return values.length === 0 || values.includes('1');
}

export const FUNNEL_CLICK_ID_HINT =
  'Counts only visitors who landed on this funnel with an ad click id (fbclid, gclid, gbraid, wbraid, ttclid, msclkid) within the selected dates, from a non-data-center network, so returning visitors without a new ad click and ad-platform crawlers (Meta re-opens every ad link from its own data centers) are left out. Untick to include organic, direct, test, returning and crawler visits.';

export const CLICK_ID_HINT =
  'Counts only visitors who landed at least once with an ad click id (fbclid, gclid, gbraid, wbraid, ttclid, msclkid) from a non-data-center network, which leaves out ad-platform crawlers (Meta re-opens every ad link from its own data centers). Untick to include organic, direct, test and crawler visits.';
