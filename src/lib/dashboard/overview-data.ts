import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { dbAll } from '@/lib/db';
import { bucketByHour, computeDelta, type DeltaResult, type AggregateInput } from './overview-helpers';
import { loadSystemActivity, type ActivityEntry } from './system-activity';
import {
  queryVisitorCount,
  queryVisitorSparkline,
  queryVisitorCountsByFunnel,
  queryAttributedOrders,
  queryLatestTrafficAt,
  queryOrderRows,
  type OrderRow,
} from './funnel-stats-queries';
import { formatCurrencyAmounts, revenueByCurrency, sumByCurrency } from './currency-totals';
import type { DomainScope } from './domain-filter';
import { conversionRate } from './analytics-helpers';
import { makeAcquisitionAds } from '@/composition/make-acquisition-ads';
import { createAdsDepsForRequest } from '@/composition/make-ads-deps';
import {
  getLastConversionAnalysisResult,
  type LastConversionAnalysisResult,
} from '@/lib/config/keys';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function safe<T>(p: Promise<T>, fallback: T): Promise<T> {
  return p.catch(() => fallback);
}

export type { ActivityEntry };

export interface KeyMetric {
  label: string;
  value: string;
  delta: { value: string; direction: 'up' | 'down'; tone: 'ok' | 'bad' | 'muted' };
  sparkline: number[];
  // Figures in other currencies that the headline value deliberately leaves out.
  note?: string;
}

export interface FunnelRow {
  id: string;
  name: string;
  runtime: 'Edge' | 'Local';
  visits24h: number;
  orders24h: number;
  conv: string;
  needsRetry: boolean;
  updatedAt: Date;
}

export interface OverviewData {
  metrics: {
    orders: KeyMetric;
    conversion: KeyMetric;
    revenue: KeyMetric;
  };
  funnels: {
    rows: FunnelRow[];
    totalCount: number;
    runningCount: number;
    lastSyncSec: number;
  };
  activity: ActivityEntry[];
  integrationsRaw: AggregateInput;
  recallRecovered: {
    count: number;
    revenue: string;
    sparkline: number[];
  };
  lastAnalysis: LastConversionAnalysisResult | null;
}

async function loadAdConnections(): Promise<AggregateInput['adPlatforms']> {
  try {
    const deps = await createAdsDepsForRequest();
    const ads = await makeAcquisitionAds(deps);
    const connections = await ads.connectionRepo.list();
    return connections.map((c) => ({
      id: c.id,
      name: c.displayName ?? c.externalAccountId,
      platform: c.platform,
      isActive: c.status === 'ACTIVE',
      credentials: {},
    }));
  } catch {
    return [];
  }
}

export async function loadOverviewData(
  now: Date = new Date(),
  opts: { scope?: DomainScope | null } = {},
): Promise<OverviewData> {
  const start24 = new Date(now.getTime() - DAY_MS);
  const start48 = new Date(now.getTime() - 2 * DAY_MS);
  const start7d = new Date(now.getTime() - 7 * DAY_MS);
  const db = getTenantPrisma();
  const scope = opts.scope ?? null;
  const host = scope?.host ?? null;

  const [
    orders48,
    allFunnels,
    adPlatforms,
    paymentConfigs,
    emailConfigs,
    activity,
    visits24,
    visitsPrev24,
    conversionSpark,
    funnelVisits,
    attributedOrders24,
    latestTrafficAt,
  ] = await dbAll([
    () => safe(queryOrderRows({ since: start48, host }), [] as OrderRow[]),
    () =>
      safe(
        db.funnel.findMany({
          orderBy: { updatedAt: 'desc' },
          select: { id: true, name: true, updatedAt: true },
        }) as Promise<Array<{ id: string; name: string; updatedAt: Date }>>,
        [],
      ),
    () => loadAdConnections(),
    () =>
      safe(
        (async () => {
          const { listPaymentAccounts, getPaymentAccountCredentials } = await import('@/lib/payments/accounts');
          const accounts = await listPaymentAccounts();
          return Promise.all(
            accounts.map(async (a) => ({
              id: a.id,
              name: a.name,
              provider: a.provider,
              isActive: a.isActive,
              boundDomainCount: a.boundDomains.length,
              credentials: await getPaymentAccountCredentials(a.id),
            })),
          );
        })() as Promise<AggregateInput['paymentConfigs']>,
        [] as AggregateInput['paymentConfigs'],
      ),
    () =>
      safe(
        (async () => {
          const { listEmailSenders } = await import('@/lib/email/domain-transport');
          return listEmailSenders();
        })() as Promise<AggregateInput['emailConfigs']>,
        [] as AggregateInput['emailConfigs'],
      ),
    () => safe(loadSystemActivity(now, 5), [] as ActivityEntry[]),
    () => safe(queryVisitorCount(null, start24, now, true, null, host), 0),
    () => safe(queryVisitorCount(null, start48, start24, true, null, host), 0),
    () => safe(queryVisitorSparkline(null, now, 24, true, host), new Array<number>(24).fill(0)),
    () => safe(queryVisitorCountsByFunnel(start24, now, host), []),
    () => safe(queryAttributedOrders(null, start24, undefined, { host }), []),
    () => safe(queryLatestTrafficAt(host), null),
  ]);
  const scopedFunnelIds = scope ? new Set(scope.funnelIds) : null;
  const funnels = scopedFunnelIds ? allFunnels.filter((f) => scopedFunnelIds.has(f.id)) : allFunnels;

  const lastAnalysis = await getLastConversionAnalysisResult().catch(() => undefined);

  const recallRecovered = await loadRecallRecovered(db, start7d, now, host);

  const orders24 = orders48.filter((o) => o.createdAt.getTime() >= start24.getTime());
  const ordersPrev24 = orders48.filter((o) => o.createdAt.getTime() < start24.getTime());
  const orders24Count = orders24.length;
  const ordersPrev24Count = ordersPrev24.length;
  const revenue = revenueByCurrency({
    orders: orders48
      .filter((o) => o.status === 'PAID')
      .map((o) => ({ currency: o.currencyCode, amountMinor: o.capturedTotal, createdAt: o.createdAt })),
    start: start24,
    end: now,
    prevStart: start48,
    prevEnd: start24,
    bucketCount: 24,
    bucketMs: HOUR_MS,
  });

  const ordersSpark = bucketByHour(orders24.map((o) => ({ createdAt: o.createdAt })), now, 24);

  const orderDelta = toMetricDelta(computeDelta(orders24Count, ordersPrev24Count));
  const revDelta = toMetricDelta(computeDelta(revenue.current, revenue.previous));
  const revenueCurrency = revenue.currency ?? 'USD';

  const conv24 = conversionRate(orders24Count, visits24);
  const convPrev24 = conversionRate(ordersPrev24Count, visitsPrev24);
  const convDelta = toMetricDelta(computeDelta(conv24, convPrev24));

  const metrics = {
    orders: { label: 'Total orders (24h)', value: formatInt(orders24Count), delta: orderDelta, sparkline: ordersSpark },
    conversion: { label: 'Conversion rate (24h)', value: `${conv24.toFixed(2)}%`, delta: convDelta, sparkline: conversionSpark },
    revenue: {
      label: revenue.others.length > 0 ? `Revenue (24h) · ${revenueCurrency}` : 'Revenue (24h)',
      value: formatMoney(revenue.current, revenueCurrency),
      delta: revDelta,
      sparkline: revenue.sparkline,
      ...(revenue.others.length > 0
        ? { note: `Also ${formatCurrencyAmounts(revenue.others, formatMoney)}, not converted` }
        : {}),
    },
  };

  const visitsByFunnel = new Map(funnelVisits.map((r) => [r.funnelId, r.visitors]));
  const ordersByFunnel = new Map<string, number>();
  for (const o of attributedOrders24) {
    if (!o.funnelId) continue;
    ordersByFunnel.set(o.funnelId, (ordersByFunnel.get(o.funnelId) ?? 0) + 1);
  }

  const topFunnels: FunnelRow[] = funnels.slice(0, 6).map((f) => {
    const v = visitsByFunnel.get(f.id) ?? 0;
    const o = ordersByFunnel.get(f.id) ?? 0;
    return {
      id: f.id,
      name: f.name,
      runtime: 'Edge',
      visits24h: v,
      orders24h: o,
      conv: `${conversionRate(o, v).toFixed(2)}%`,
      needsRetry: false,
      updatedAt: f.updatedAt,
    };
  });

  const lastEditMs = funnels.reduce((min, f) => Math.min(min, now.getTime() - f.updatedAt.getTime()), Infinity);
  const lastTrafficMs = latestTrafficAt ? now.getTime() - latestTrafficAt.getTime() : Infinity;
  const lastSyncMs = Math.min(lastEditMs, lastTrafficMs);
  const lastSyncSec = isFinite(lastSyncMs) ? Math.max(0, Math.floor(lastSyncMs / 1000)) : 0;

  return {
    metrics,
    funnels: { rows: topFunnels, totalCount: funnels.length, runningCount: funnels.length, lastSyncSec },
    activity,
    integrationsRaw: { adPlatforms, paymentConfigs, emailConfigs, sites: [] },
    recallRecovered,
    lastAnalysis: lastAnalysis ?? null,
  };
}

interface RecoveredAttemptRow {
  checkoutRef: string;
  updatedAt: Date;
}

async function loadRecallRecovered(
  db: ReturnType<typeof getTenantPrisma>,
  start7d: Date,
  now: Date,
  host: string | null,
): Promise<OverviewData['recallRecovered']> {
  const recovered = await safe(
    db.recallAttempt.findMany({
      where: { status: 'recovered', updatedAt: { gte: start7d } },
      select: { checkoutRef: true, updatedAt: true },
    }) as Promise<RecoveredAttemptRow[]>,
    [],
  );

  if (recovered.length === 0) {
    return { count: 0, revenue: formatMoney(0), sparkline: new Array<number>(24 * 7).fill(0) };
  }

  const refs = Array.from(new Set(recovered.map((r) => r.checkoutRef)));
  const orders = await safe(queryOrderRows({ saleRefs: refs, host }), [] as OrderRow[]);
  const orderBySale = new Map(orders.map((o) => [o.saleRef, o]));
  // A recovery with no order cannot be placed on a domain, so it only counts unfiltered.
  const counted = host ? recovered.filter((r) => orderBySale.has(r.checkoutRef)) : recovered;
  const amounts = sumByCurrency(
    counted.flatMap((r) => {
      const order = orderBySale.get(r.checkoutRef);
      return order ? [order] : [];
    }),
    (o) => o.currencyCode,
    (o) => o.capturedTotal / 100,
  );

  const sparkline = bucketByHour(counted.map((r) => ({ createdAt: r.updatedAt })), now, 24 * 7);
  const revenue = amounts.length > 0 ? formatCurrencyAmounts(amounts, formatMoney) : formatMoney(0);

  return { count: counted.length, revenue, sparkline };
}

function toMetricDelta(d: DeltaResult) {
  return { value: d.value, direction: d.direction, tone: d.tone };
}

function formatInt(n: number): string {
  return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function formatMoney(n: number, currency = 'USD'): string {
  const fixed = (Math.abs(n) >= 1000 ? Math.round(n).toString() : n.toFixed(2)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return currency === 'USD' ? `$${fixed}` : `${fixed} ${currency}`;
}
