import { getTenantPrisma } from '../modules/platform/infra/prisma-tenant-extension';
import { getBasePrisma } from '../lib/db';
import { getCurrentTenantId } from '../lib/tenant/context';
import { localDayStartUtc } from '../modules/acquisition-ads/domain/local-time';
import { getStorageContext } from '../lib/config/storage';
import { buildStaticUrl } from '../lib/s3';
import type { PluginReadAdCountryMetric, PluginReadAdCreative, PluginReadAdFallbackAccount, PluginReadAdHourOfDayMetric, PluginReadAdMetric } from '../lib/plugins/types';

const MAX_AD_ROWS = 50_000;

const dayStart = (date: string) => new Date(`${date.slice(0, 10)}T00:00:00.000Z`);
const shiftDay = (date: string, days: number) => new Date(dayStart(date).getTime() + days * 86_400_000).toISOString().slice(0, 10);
const nextDay = (date: string) => shiftDay(date, 1);

const IANA_NAME = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/;

export function isTimeZone(tz: string | null | undefined): tz is string {
  if (!tz || !IANA_NAME.test(tz)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function assertTimeZone(tz: string): void {
  if (!isTimeZone(tz)) throw new Error(`Unknown time zone: ${JSON.stringify(tz)}`);
}

// A zone Intl accepts can still be unknown to the server's tzdata (e.g. "US/Pacific-New").
const PG_UNKNOWN_ZONE = /time zone ".*" not recognized/;

export function isUnknownTimeZoneError(err: unknown): boolean {
  const e = err as { message?: unknown; code?: unknown; meta?: { message?: unknown; driverAdapterError?: { cause?: { message?: unknown; originalMessage?: unknown } } }; cause?: { message?: unknown } } | null;
  if (!e || typeof e !== 'object') return false;
  const cause = e.meta?.driverAdapterError?.cause;
  return [e.message, e.meta?.message, cause?.message, cause?.originalMessage, e.cause?.message].some(
    (m) => typeof m === 'string' && PG_UNKNOWN_ZONE.test(m),
  );
}

interface ConnectionInfo { id: string; accountName: string | null; accountTimezone: string | null }
interface ConnectionDay { connectionId: string; date: string; hasSpend: boolean }

// A connection is covered when its timezone is known and every account day with spend has hourly rows.
export function coveredConnectionIds(
  connections: ConnectionInfo[],
  days: ConnectionDay[],
  hourlyDays: Array<{ connectionId: string; date: string }>,
): Set<string> {
  const hourly = new Set(hourlyDays.map((d) => `${d.connectionId}|${d.date}`));
  const missing = new Set(days.filter((d) => d.hasSpend && !hourly.has(`${d.connectionId}|${d.date}`)).map((d) => d.connectionId));
  return new Set(connections.filter((c) => isTimeZone(c.accountTimezone) && !missing.has(c.id)).map((c) => c.id));
}

export function fallbackAccountsOf(connections: ConnectionInfo[], days: ConnectionDay[], covered: Set<string>): PluginReadAdFallbackAccount[] {
  const withRows = new Set(days.map((d) => d.connectionId));
  return connections
    .filter((c) => withRows.has(c.id) && !covered.has(c.id))
    .sort((a, b) => (a.accountName ?? '').localeCompare(b.accountName ?? '') || a.id.localeCompare(b.id))
    .map((c) => ({ accountName: c.accountName, accountTimezone: c.accountTimezone }));
}

interface MetricValues {
  creativeId: string;
  currency: string;
  spendMinor: number;
  impressions: number;
  clicks: number;
  linkClicks: number | null;
}

async function loadAdContext(creativeIds: string[]) {
  const db = getTenantPrisma();
  const creatives = await db.adCreative.findMany({
    where: { id: { in: creativeIds } },
    select: {
      id: true, connectionId: true, externalAdId: true, name: true,
      campaignExternalId: true, campaignName: true, adsetExternalId: true, adsetName: true,
      autoFunnelId: true, manualFunnelId: true,
    },
  });
  const connections = await db.adAccountConnection.findMany({
    where: { id: { in: [...new Set(creatives.map((c) => c.connectionId))] } },
    select: { id: true, platform: true, externalAccountId: true, displayName: true, reportingTimezone: true },
  });
  const creativeById = new Map(creatives.map((c) => [c.id, c]));
  const connectionById = new Map(connections.map((c) => [c.id, c]));
  return (m: MetricValues): Omit<PluginReadAdMetric, 'date' | 'dayZone'> | null => {
    const creative = creativeById.get(m.creativeId);
    if (!creative) return null;
    const connection = connectionById.get(creative.connectionId);
    if (!connection) return null;
    return {
      connectionId: creative.connectionId,
      platform: connection.platform,
      accountId: connection.externalAccountId,
      accountName: connection.displayName,
      accountTimezone: connection.reportingTimezone,
      currency: m.currency,
      campaignId: creative.campaignExternalId,
      campaignName: creative.campaignName,
      adsetId: creative.adsetExternalId,
      adsetName: creative.adsetName,
      adId: creative.externalAdId,
      adName: creative.name,
      funnelId: creative.manualFunnelId ?? creative.autoFunnelId,
      spendMinor: m.spendMinor,
      impressions: m.impressions,
      clicks: m.clicks,
      linkClicks: m.linkClicks,
    };
  };
}

async function readDailyMetrics(from: string, to: string, connectionIds?: string[]) {
  const metrics = await getTenantPrisma().adDailyMetric.findMany({
    where: {
      date: { gte: dayStart(from), lte: dayStart(to) },
      ...(connectionIds ? { creative: { connectionId: { in: connectionIds } } } : {}),
    },
    orderBy: [{ date: 'asc' }, { id: 'asc' }],
    take: MAX_AD_ROWS + 1,
    select: { creativeId: true, date: true, currency: true, spendMinor: true, impressions: true, clicks: true, linkClicks: true },
  });
  const truncated = metrics.length > MAX_AD_ROWS;
  if (truncated) metrics.length = MAX_AD_ROWS;
  return { metrics: metrics.map((m) => ({ ...m, date: m.date.toISOString().slice(0, 10) })), truncated };
}

async function toAccountDayRows(metrics: Array<MetricValues & { date: string }>): Promise<PluginReadAdMetric[]> {
  if (metrics.length === 0) return [];
  const toRow = await loadAdContext([...new Set(metrics.map((m) => m.creativeId))]);
  const rows: PluginReadAdMetric[] = [];
  for (const m of metrics) {
    const base = toRow(m);
    if (base) rows.push({ ...base, date: m.date, dayZone: base.accountTimezone });
  }
  return rows;
}

// ad_hourly_metrics."hourStart" is `timestamp without time zone` holding UTC wall time:
// `(h."hourStart" AT TIME ZONE 'UTC')` makes it a timestamptz, then `AT TIME ZONE <zone>` yields the
// wall time in that zone. Range bounds arrive as ISO instants and are turned into UTC wall time on the
// constant side, so the (tenantId, hourStart) index is used and the session TimeZone never matters.
const LOCAL_HOUR = (zone: string) => `((h."hourStart" AT TIME ZONE 'UTC') AT TIME ZONE ${zone})`;
const UTC_WALL = (param: string) => `(${param}::timestamptz AT TIME ZONE 'UTC')`;

const CONNECTION_DAYS_SQL = `
  SELECT cr."connectionId" AS "connectionId", to_char(m."date", 'YYYY-MM-DD') AS "date",
         bool_or(m."spendMinor" > 0) AS "hasSpend"
  FROM "ad_daily_metrics" m
  JOIN "ad_creatives" cr ON cr."id" = m."creativeId" AND cr."tenantId" = m."tenantId"
  WHERE m."tenantId" = $1 AND m."date" >= $2::date AND m."date" <= $3::date
  GROUP BY 1, 2`;

// Hourly rows per connection per account-local day. The UTC window is widened by two days on each
// side, which covers every UTC offset; the account-day filter happens when matching spend days.
const HOURLY_ACCOUNT_DAYS_SQL = `
  SELECT z."id" AS "connectionId", to_char(${LOCAL_HOUR('z."tz"')}::date, 'YYYY-MM-DD') AS "date"
  FROM "ad_hourly_metrics" h
  JOIN "ad_creatives" cr ON cr."id" = h."creativeId" AND cr."tenantId" = h."tenantId"
  JOIN unnest($4::text[], $5::text[]) AS z("id", "tz") ON z."id" = cr."connectionId"
  WHERE h."tenantId" = $1 AND h."hourStart" >= ($2::date - 2) AND h."hourStart" < ($3::date + 3)
  GROUP BY 1, 2`;

const SUMS = `SUM(h."spendMinor")::bigint AS "spendMinor", SUM(h."impressions")::bigint AS "impressions",
         SUM(h."clicks")::bigint AS "clicks", SUM(h."linkClicks")::bigint AS "linkClicks"`;

const HOURLY_FROM = `
  FROM "ad_hourly_metrics" h
  JOIN "ad_creatives" cr ON cr."id" = h."creativeId" AND cr."tenantId" = h."tenantId"
  WHERE h."tenantId" = $1 AND cr."connectionId" = ANY($2::text[])
    AND h."hourStart" >= ${UTC_WALL('$3')} AND h."hourStart" < ${UTC_WALL('$4')}`;

const HOURLY_BY_DAY_SQL = `
  SELECT h."creativeId" AS "creativeId", to_char(${LOCAL_HOUR('$5')}::date, 'YYYY-MM-DD') AS "date",
         h."currency" AS "currency", ${SUMS}
  ${HOURLY_FROM}
  GROUP BY 1, 2, 3
  ORDER BY 2, 1, 3
  LIMIT $6`;

const HOURLY_BY_HOUR_SQL = `
  SELECT h."creativeId" AS "creativeId", EXTRACT(HOUR FROM ${LOCAL_HOUR('$5')})::int AS "hour",
         h."currency" AS "currency", ${SUMS}
  ${HOURLY_FROM}
  GROUP BY 1, 2, 3
  ORDER BY 2, 1, 3
  LIMIT $6`;

interface SumRow { creativeId: string; currency: string; spendMinor: unknown; impressions: unknown; clicks: unknown; linkClicks: unknown }

const sums = (r: SumRow): MetricValues => ({
  creativeId: r.creativeId,
  currency: r.currency,
  spendMinor: Number(r.spendMinor),
  impressions: Number(r.impressions),
  clicks: Number(r.clicks),
  linkClicks: r.linkClicks === null ? null : Number(r.linkClicks),
});

async function listConnectionInfo(): Promise<ConnectionInfo[]> {
  return (
    await getTenantPrisma().adAccountConnection.findMany({ select: { id: true, displayName: true, reportingTimezone: true } })
  ).map((c) => ({ id: c.id, accountName: c.displayName, accountTimezone: c.reportingTimezone }));
}

// A viewer day can reach one account day past either end of the range, so coverage is checked
// on account days from-1..to+1; the fallback list names accounts with rows inside from..to.
async function resolveCoverage(from: string, to: string) {
  const db = getBasePrisma();
  const tenantId = getCurrentTenantId();
  const connections = await listConnectionInfo();
  const zoned = connections.filter((c) => isTimeZone(c.accountTimezone));
  const [edgeFrom, edgeTo] = [shiftDay(from, -1), shiftDay(to, 1)];
  const [days, hourlyDays] = await Promise.all([
    db.$queryRawUnsafe<ConnectionDay[]>(CONNECTION_DAYS_SQL, tenantId, edgeFrom, edgeTo),
    zoned.length === 0
      ? Promise.resolve([])
      : db.$queryRawUnsafe<Array<{ connectionId: string; date: string }>>(
        HOURLY_ACCOUNT_DAYS_SQL, tenantId, edgeFrom, edgeTo, zoned.map((c) => c.id), zoned.map((c) => c.accountTimezone),
      ),
  ]);
  const covered = coveredConnectionIds(connections, days, hourlyDays);
  const inRange = days.filter((d) => d.date >= from.slice(0, 10) && d.date <= to.slice(0, 10));
  return { connections, covered, fallbackAccounts: fallbackAccountsOf(connections, inRange, covered) };
}

// Every connection on its account days, for when the server cannot evaluate a zone.
async function allDailyFallback(from: string, to: string) {
  const [connections, days] = await Promise.all([
    listConnectionInfo(),
    getBasePrisma().$queryRawUnsafe<ConnectionDay[]>(CONNECTION_DAYS_SQL, getCurrentTenantId(), from, to),
  ]);
  return fallbackAccountsOf(connections, days, new Set());
}

function hourlyWindow(from: string, to: string, tz: string) {
  return [localDayStartUtc(from.slice(0, 10), tz).toISOString(), localDayStartUtc(nextDay(to), tz).toISOString()];
}

const compareRows = (a: PluginReadAdMetric, b: PluginReadAdMetric) =>
  a.date.localeCompare(b.date) || a.connectionId.localeCompare(b.connectionId) || a.adId.localeCompare(b.adId) || a.currency.localeCompare(b.currency);

export async function readAdMetrics(args: { from: string; to: string; tz?: string }): Promise<{
  rows: PluginReadAdMetric[];
  truncated: boolean;
  fallbackAccounts: PluginReadAdFallbackAccount[];
}> {
  if (args.tz === undefined) {
    const { metrics, truncated } = await readDailyMetrics(args.from, args.to);
    return { rows: await toAccountDayRows(metrics), truncated, fallbackAccounts: [] };
  }
  assertTimeZone(args.tz);
  try {
    return await readZonedAdMetrics(args.from, args.to, args.tz);
  } catch (err) {
    if (!isUnknownTimeZoneError(err)) throw err;
    const { metrics, truncated } = await readDailyMetrics(args.from, args.to);
    return { rows: await toAccountDayRows(metrics), truncated, fallbackAccounts: await allDailyFallback(args.from, args.to) };
  }
}

async function readZonedAdMetrics(from: string, to: string, tz: string) {
  const { connections, covered, fallbackAccounts } = await resolveCoverage(from, to);
  const uncovered = connections.filter((c) => !covered.has(c.id)).map((c) => c.id);

  const daily = uncovered.length > 0 ? await readDailyMetrics(from, to, uncovered) : { metrics: [], truncated: false };
  let hourlyTruncated = false;
  const hourlyRows: PluginReadAdMetric[] = [];
  if (covered.size > 0) {
    const [start, end] = hourlyWindow(from, to, tz);
    const sumRows = await getBasePrisma().$queryRawUnsafe<Array<SumRow & { date: string }>>(
      HOURLY_BY_DAY_SQL, getCurrentTenantId(), [...covered], start, end, tz, MAX_AD_ROWS + 1,
    );
    hourlyTruncated = sumRows.length > MAX_AD_ROWS;
    if (hourlyTruncated) sumRows.length = MAX_AD_ROWS;
    if (sumRows.length > 0) {
      const toRow = await loadAdContext([...new Set(sumRows.map((r) => r.creativeId))]);
      for (const r of sumRows) {
        const base = toRow(sums(r));
        if (base) hourlyRows.push({ ...base, date: r.date, dayZone: tz });
      }
    }
  }

  const rows = [...(await toAccountDayRows(daily.metrics)), ...hourlyRows].sort(compareRows);
  const truncated = daily.truncated || hourlyTruncated || rows.length > MAX_AD_ROWS;
  if (rows.length > MAX_AD_ROWS) rows.length = MAX_AD_ROWS;
  return { rows, truncated, fallbackAccounts };
}

export async function readAdMetricsByHour(args: { from: string; to: string; tz: string }): Promise<{
  rows: PluginReadAdHourOfDayMetric[];
  truncated: boolean;
  fallbackAccounts: PluginReadAdFallbackAccount[];
}> {
  assertTimeZone(args.tz);
  try {
    return await readZonedAdMetricsByHour(args.from, args.to, args.tz);
  } catch (err) {
    if (!isUnknownTimeZoneError(err)) throw err;
    return { rows: [], truncated: false, fallbackAccounts: await allDailyFallback(args.from, args.to) };
  }
}

async function readZonedAdMetricsByHour(from: string, to: string, tz: string) {
  const { covered, fallbackAccounts } = await resolveCoverage(from, to);
  if (covered.size === 0) return { rows: [], truncated: false, fallbackAccounts };
  const [start, end] = hourlyWindow(from, to, tz);
  const sumRows = await getBasePrisma().$queryRawUnsafe<Array<SumRow & { hour: number }>>(
    HOURLY_BY_HOUR_SQL, getCurrentTenantId(), [...covered], start, end, tz, MAX_AD_ROWS + 1,
  );
  const truncated = sumRows.length > MAX_AD_ROWS;
  if (truncated) sumRows.length = MAX_AD_ROWS;
  if (sumRows.length === 0) return { rows: [], truncated, fallbackAccounts };
  const toRow = await loadAdContext([...new Set(sumRows.map((r) => r.creativeId))]);
  const rows: PluginReadAdHourOfDayMetric[] = [];
  for (const r of sumRows) {
    const base = toRow(sums(r));
    if (base) rows.push({ ...base, hour: Number(r.hour) });
  }
  return { rows, truncated, fallbackAccounts };
}

export async function readAdCountryMetrics(args: { from: string; to: string }): Promise<{ rows: PluginReadAdCountryMetric[]; truncated: boolean }> {
  const metrics = await getTenantPrisma().adDailyCountryMetric.findMany({
    where: { date: { gte: dayStart(args.from), lte: dayStart(args.to) } },
    orderBy: [{ date: 'asc' }, { id: 'asc' }],
    take: MAX_AD_ROWS + 1,
    select: { creativeId: true, date: true, country: true, currency: true, spendMinor: true, impressions: true, clicks: true, linkClicks: true },
  });
  const truncated = metrics.length > MAX_AD_ROWS;
  if (truncated) metrics.length = MAX_AD_ROWS;
  if (metrics.length === 0) return { rows: [], truncated };
  const toRow = await loadAdContext([...new Set(metrics.map((m) => m.creativeId))]);
  const rows: PluginReadAdCountryMetric[] = [];
  for (const m of metrics) {
    const base = toRow(m);
    if (base) rows.push({ ...base, date: m.date.toISOString().slice(0, 10), dayZone: base.accountTimezone, country: m.country });
  }
  return { rows, truncated };
}

const MAX_CREATIVE_IDS = 1000;

export async function readAdCreatives(args: { adIds: string[] }): Promise<PluginReadAdCreative[]> {
  if (args.adIds.length > MAX_CREATIVE_IDS) throw new Error(`adCreatives accepts at most ${MAX_CREATIVE_IDS} ids`);
  if (args.adIds.length === 0) return [];
  const db = getTenantPrisma();
  const creatives = await db.adCreative.findMany({
    where: { externalAdId: { in: args.adIds } },
    orderBy: [{ lastSeenAt: 'desc' }, { id: 'asc' }],
    select: { connectionId: true, externalAdId: true, format: true, headline: true, body: true, thumbnailKey: true, thumbnailSourceUrl: true },
  });
  if (creatives.length === 0) return [];
  const connections = await db.adAccountConnection.findMany({
    where: { id: { in: [...new Set(creatives.map((c) => c.connectionId))] } },
    select: { id: true, platform: true },
  });
  const platformById = new Map(connections.map((c) => [c.id, c.platform]));
  const storage = creatives.some((c) => c.thumbnailKey) ? await getStorageContext() : null;
  const seen = new Set<string>();
  const out: PluginReadAdCreative[] = [];
  for (const c of creatives) {
    const platform = platformById.get(c.connectionId);
    if (!platform) continue;
    const key = `${platform}|${c.externalAdId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const thumbnailUrl = c.thumbnailKey && storage?.s3Config ? buildStaticUrl(c.thumbnailKey, storage.staticBase) : c.thumbnailSourceUrl;
    out.push({ platform, adId: c.externalAdId, format: c.format, headline: c.headline, body: c.body, thumbnailUrl: thumbnailUrl ?? null });
  }
  return out;
}

const SYNCING_WINDOW_MS = 15 * 60_000;

export async function readAdSyncStatus(): Promise<{ oauthConnections: number; lastSyncAt: string | null; lastRunAt: string | null; syncing: boolean }> {
  const db = getTenantPrisma();
  const [oauthConnections, latest, lastRun, running] = await Promise.all([
    db.adAccountConnection.count({ where: { credentialKind: 'OAUTH' } }),
    db.adAccountConnection.findFirst({
      where: { lastInsightsSyncAt: { not: null } },
      orderBy: { lastInsightsSyncAt: 'desc' },
      select: { lastInsightsSyncAt: true },
    }),
    db.adSyncRun.findFirst({ orderBy: { startedAt: 'desc' }, select: { startedAt: true } }),
    db.adSyncRun.findFirst({
      where: { status: 'RUNNING', startedAt: { gte: new Date(Date.now() - SYNCING_WINDOW_MS) } },
      select: { id: true },
    }),
  ]);
  return {
    oauthConnections,
    lastSyncAt: latest?.lastInsightsSyncAt?.toISOString() ?? null,
    lastRunAt: lastRun?.startedAt?.toISOString() ?? null,
    syncing: running !== null,
  };
}
