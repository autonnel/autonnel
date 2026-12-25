import { getBasePrisma } from '@/lib/db';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { clickIdArrivalClause } from '@/lib/dashboard/funnel-stats-queries';
import { urlHostSql, orderHostSql } from '@/lib/dashboard/domain-filter';
import { getCurrencySettings } from '@/lib/currency/settings';
import { rateOn } from '@/lib/currency/rates';
import { paymentMethodKey } from '@/lib/analytics/payment-methods';
import { bump, countryKey, emptyFunnelMetrics, sumFunnelMetrics, type FunnelMetrics } from '@/lib/analytics/funnel-metrics';
import type { VisibleFunnels } from '@/lib/plugins/types';
import { narrowScopeByAttributes, parseTagTerms } from '@/lib/tags/filter';
import { makeTags } from '../make-tags';
import { loadLandingLayouts, type LandingLayout } from './make-stats';

export interface PageMetricsQuery {
  start: Date;
  end: Date;
  clickIdOnly: boolean;
  visible: VisibleFunnels;
  tags?: string[];
}

export interface PageMetricsFunnel {
  funnelId: string;
  name: string;
  metrics: FunnelMetrics;
}

export interface PageMetricsSite {
  host: string;
  metrics: FunnelMetrics;
  funnels: PageMetricsFunnel[];
}

export interface PageMetricsResult {
  sites: PageMetricsSite[];
  total: FunnelMetrics;
  currency: string;
  // Revenue in a currency without a rate for its day is left out of the totals.
  currencyIssue: boolean;
}

const PAID_ORDER_STATUSES = ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'SHIPPED', 'DELIVERED'];
const NO_HOST = '(unknown host)';
const SALE_VISITOR = `COALESCE(p."checkoutSnapshot"->>'visitorId', p."saleRef")`;
const SALE_FUNNEL = `p."checkoutSnapshot"->>'funnelId'`;
const SALE_HOST = `lower(p."checkoutSnapshot"->>'host')`;
const SALE_COUNTRY = `COALESCE(p."checkoutSnapshot"->'buyer'->'address'->>'countryCode', p."checkoutSnapshot"->'buyer'->'address'->>'country')`;

type Row = Record<string, unknown>;

function num(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string') return Number(value) || 0;
  return 0;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

class Ledger {
  readonly cells = new Map<string, FunnelMetrics>();

  constructor(private readonly funnelIds: ReadonlySet<string>) {}

  at(host: unknown, funnelId: unknown): FunnelMetrics | null {
    const funnel = str(funnelId);
    if (!funnel || !this.funnelIds.has(funnel)) return null;
    const key = `${str(host) ?? NO_HOST}\u0000${funnel}`;
    let cell = this.cells.get(key);
    if (!cell) {
      cell = emptyFunnelMetrics();
      this.cells.set(key, cell);
    }
    return cell;
  }
}

function windowParams(query: PageMetricsQuery, params: unknown[], column: string, visitor: string, funnel: string): string {
  const from = `$${params.push(query.start)}`;
  const to = `$${params.push(query.end)}`;
  return ` AND ${column} >= ${from} AND ${column} <= ${to}${clickIdArrivalClause(query.clickIdOnly, visitor, funnel, from, to)}`;
}

async function loadEvents(query: PageMetricsQuery, layouts: LandingLayout[], ledger: Ledger): Promise<void> {
  const notFirst = layouts.flatMap((l) => l.notFirstPageIds.map((pageId) => [l.funnelId, pageId] as const));
  const last = layouts.flatMap((l) => (l.lastPageId ? [[l.funnelId, l.lastPageId] as const] : []));
  const params: unknown[] = [
    getCurrentTenantId(),
    layouts.map((l) => l.funnelId),
    notFirst.map(([f]) => f),
    notFirst.map(([, p]) => p),
    last.map(([f]) => f),
    last.map(([, p]) => p),
  ];
  const where = windowParams(query, params, 'e."occurredAt"', 'e."visitorId"', 'e."funnelId"');
  const host = urlHostSql('e."url"');
  const base = getBasePrisma();
  const stagesSql = `
    WITH not_first AS (SELECT * FROM unnest($3::text[], $4::text[]) AS t("funnelId", "pageId")),
         last_lp AS (SELECT * FROM unnest($5::text[], $6::text[]) AS t("funnelId", "pageId"))
    SELECT ${host} AS host, e."funnelId" AS "funnelId",
           COUNT(DISTINCT e."visitorId") FILTER (
             WHERE e."kind" = 'page_view' AND NOT EXISTS (
               SELECT 1 FROM not_first n WHERE n."funnelId" = e."funnelId" AND n."pageId" = e."pageId"))::int AS lp1,
           COUNT(DISTINCT e."visitorId") FILTER (
             WHERE e."kind" = 'page_view' AND EXISTS (
               SELECT 1 FROM last_lp l WHERE l."funnelId" = e."funnelId" AND l."pageId" = e."pageId"))::int AS lp2,
           COUNT(DISTINCT e."visitorId") FILTER (WHERE e."kind" = 'checkout_view')::int AS checkout,
           COUNT(DISTINCT e."visitorId") FILTER (
             WHERE e."kind" = 'add_to_cart' AND e."metadata"->'items'->>'userInitiated' = 'true')::int AS "prodSel",
           COUNT(DISTINCT e."visitorId") FILTER (WHERE e."kind" = 'payment_button_click')::int AS uclick
    FROM "user_activity_events" e
    WHERE e."tenantId" = $1 AND e."funnelId" = ANY($2)
      AND e."kind" IN ('page_view', 'checkout_view', 'add_to_cart', 'payment_button_click')${where}
    GROUP BY 1, 2`;
  const methodParams: unknown[] = [getCurrentTenantId(), layouts.map((l) => l.funnelId)];
  const methodWhere = windowParams(query, methodParams, 'e."occurredAt"', 'e."visitorId"', 'e."funnelId"');
  const methodsSql = `
    SELECT ${host} AS host, e."funnelId" AS "funnelId",
           e."metadata"->>'provider' AS provider, e."metadata"->>'flow' AS flow,
           COUNT(DISTINCT e."visitorId")::int AS visitors
    FROM "user_activity_events" e
    WHERE e."tenantId" = $1 AND e."funnelId" = ANY($2) AND e."kind" = 'payment_button_click'${methodWhere}
    GROUP BY 1, 2, 3, 4`;
  const [stages, methods] = await Promise.all([
    base.$queryRawUnsafe<Row[]>(stagesSql, ...params),
    base.$queryRawUnsafe<Row[]>(methodsSql, ...methodParams),
  ]);
  const hasLp2 = new Set(layouts.filter((l) => l.lastPageId).map((l) => l.funnelId));
  for (const row of stages) {
    const cell = ledger.at(row.host, row.funnelId);
    if (!cell) continue;
    const lp1 = num(row.lp1);
    const lp2 = num(row.lp2);
    const twoPages = hasLp2.has(String(row.funnelId));
    cell.lp1 += lp1;
    cell.lp2 += twoPages ? lp2 : 0;
    cell.lp2Base += twoPages ? lp1 : 0;
    cell.pcBase += twoPages ? lp2 : lp1;
    cell.checkout += num(row.checkout);
    cell.prodSel += num(row.prodSel);
    cell.uclick += num(row.uclick);
  }
  for (const row of methods) {
    const cell = ledger.at(row.host, row.funnelId);
    const method = paymentMethodKey(row.provider, row.flow);
    if (cell && method) bump(cell.uclickByMethod, method, num(row.visitors));
  }
}

async function loadSales(query: PageMetricsQuery, funnelIds: string[], ledger: Ledger): Promise<void> {
  const base = getBasePrisma();
  const orderParams: unknown[] = [getCurrentTenantId(), funnelIds];
  const orderWhere = windowParams(query, orderParams, 'p."createdAt"', SALE_VISITOR, SALE_FUNNEL);
  const startedSql = `
    SELECT ${SALE_HOST} AS host, ${SALE_FUNNEL} AS "funnelId", ${SALE_COUNTRY} AS country,
           COUNT(DISTINCT ${SALE_VISITOR})::int AS visitors
    FROM "payment_intents" p
    WHERE p."tenantId" = $1 AND ${SALE_FUNNEL} = ANY($2)${orderWhere}
    GROUP BY 1, 2, 3`;
  const paidParams: unknown[] = [getCurrentTenantId(), funnelIds];
  const paidWhere = windowParams(query, paidParams, 'p."createdAt"', SALE_VISITOR, SALE_FUNNEL);
  const paidSql = `
    SELECT ${SALE_HOST} AS host, ${SALE_FUNNEL} AS "funnelId", ${SALE_COUNTRY} AS country,
           p."provider" AS provider, p."checkoutSnapshot"->>'paymentFlow' AS flow,
           ARRAY(
             SELECT DISTINCT (l->>'upsellIndex')::int
             FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p."checkoutSnapshot"->'lines') = 'array'
                                            THEN p."checkoutSnapshot"->'lines' ELSE '[]'::jsonb END) l
             WHERE l->>'upsellIndex' ~ '^[0-9]+$'
           ) AS upsells
    FROM "payment_intents" p
    WHERE p."tenantId" = $1 AND ${SALE_FUNNEL} = ANY($2) AND p."status" = 'CAPTURED'${paidWhere}`;
  const [started, paid] = await Promise.all([
    base.$queryRawUnsafe<Row[]>(startedSql, ...orderParams),
    base.$queryRawUnsafe<Row[]>(paidSql, ...paidParams),
  ]);
  for (const row of started) {
    const cell = ledger.at(row.host, row.funnelId);
    if (!cell) continue;
    const visitors = num(row.visitors);
    cell.orders += visitors;
    bump(cell.orderCountries, countryKey(row.country), visitors);
  }
  for (const row of paid) {
    const cell = ledger.at(row.host, row.funnelId);
    if (!cell) continue;
    const method = paymentMethodKey(row.provider, row.flow) ?? 'other';
    cell.paid += 1;
    bump(cell.paidByMethod, method);
    bump((cell.paidCountries[countryKey(row.country)] ??= {}), method);
    const upsells = Array.isArray(row.upsells) ? row.upsells.map(num) : [];
    if (upsells.length > 0) cell.upsellSales += 1;
    for (const index of upsells) bump(cell.upsellByIndex, String(index + 1));
  }
}

async function loadRevenue(query: PageMetricsQuery, funnelIds: string[], ledger: Ledger, currency: string): Promise<boolean> {
  const params: unknown[] = [getCurrentTenantId(), funnelIds, PAID_ORDER_STATUSES];
  const where = windowParams(query, params, 'o."createdAt"', `o."attribution"->>'visitorId'`, `o."attribution"->>'funnelId'`);
  const rows = await getBasePrisma().$queryRawUnsafe<Row[]>(
    `SELECT ${orderHostSql('o')} AS host, o."attribution"->>'funnelId' AS "funnelId", o."currencyCode" AS currency,
            to_char(o."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, SUM(o."capturedTotal")::bigint AS minor
     FROM "orders" o
     WHERE o."tenantId" = $1 AND o."attribution"->>'funnelId' = ANY($2) AND o."status"::text = ANY($3)${where}
     GROUP BY 1, 2, 3, 4`,
    ...params,
  );
  const rates = new Map<string, Promise<number | null>>();
  const rateFor = (from: string, day: string) => {
    if (from === currency) return Promise.resolve(1);
    const key = `${from}>${day}`;
    if (!rates.has(key)) rates.set(key, rateOn(day, from, currency).catch(() => null));
    return rates.get(key)!;
  };
  let issue = false;
  for (const row of rows) {
    const cell = ledger.at(row.host, row.funnelId);
    if (!cell) continue;
    const rate = await rateFor(String(row.currency || currency).toUpperCase(), String(row.day));
    if (rate === null) {
      issue = true;
      continue;
    }
    cell.revenue += Math.round(num(row.minor) * rate);
  }
  return issue;
}

async function loadFunnelNames(visible: VisibleFunnels, tags: string[]): Promise<Map<string, string>> {
  const rows = await getBasePrisma().$queryRawUnsafe<Array<{ id: string; name: string }>>(
    `SELECT id, name FROM "funnels" WHERE "tenantId" = $1`,
    getCurrentTenantId(),
  );
  let scope = visible;
  if (tags.length > 0) {
    const service = makeTags();
    const [keys, held] = await Promise.all([service.keys('funnel'), service.attributesOf('funnel', rows.map((r) => r.id))]);
    scope = narrowScopeByAttributes(visible, rows.map((r) => ({ id: r.id, attributes: held.get(r.id) ?? {} })), parseTagTerms(tags, keys));
  }
  const allowed = scope.all ? null : new Set(scope.funnelIds);
  return new Map(rows.filter((r) => !allowed || allowed.has(r.id)).map((r) => [r.id, r.name]));
}

export async function loadPageMetrics(query: PageMetricsQuery): Promise<PageMetricsResult> {
  const [names, settings] = await Promise.all([loadFunnelNames(query.visible, query.tags ?? []), getCurrencySettings()]);
  const currency = settings.reportingCurrency;
  const funnelIds = [...names.keys()];
  if (funnelIds.length === 0) return { sites: [], total: emptyFunnelMetrics(), currency, currencyIssue: false };

  const ledger = new Ledger(new Set(funnelIds));
  const layouts = await loadLandingLayouts(funnelIds);
  const [, , currencyIssue] = await Promise.all([
    loadEvents(query, layouts, ledger),
    loadSales(query, funnelIds, ledger),
    loadRevenue(query, funnelIds, ledger, currency),
  ]);

  const byHost = new Map<string, PageMetricsFunnel[]>();
  for (const [key, metrics] of ledger.cells) {
    const [host, funnelId] = key.split('\u0000');
    const list = byHost.get(host) ?? [];
    list.push({ funnelId, name: names.get(funnelId) ?? funnelId, metrics });
    byHost.set(host, list);
  }
  const sites = [...byHost].map(([host, funnels]) => ({
    host,
    funnels: funnels.sort((a, b) => b.metrics.lp1 - a.metrics.lp1 || a.name.localeCompare(b.name)),
    metrics: sumFunnelMetrics(funnels.map((f) => f.metrics)),
  }));
  sites.sort((a, b) => b.metrics.lp1 - a.metrics.lp1 || a.host.localeCompare(b.host));
  return { sites, total: sumFunnelMetrics(sites.map((s) => s.metrics)), currency, currencyIssue };
}
