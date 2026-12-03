import { getBasePrisma } from '@/lib/db';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { decodeCursor, encodeCursor } from './cursor';
import { clampLimit, utcDate, watermark, type SyncPage, type SyncPageArgs } from './common';
import { toIsoMinor } from './money';
import { syncPlatform } from './attribution';

export interface SyncAdSpend {
  platform: string;
  accountId: string;
  accountTimezone: string;
  adId: string;
  adsetId: string;
  campaignId: string;
  date: string;
  currency: string;
  spendMinor: number;
  impressions: number;
  clicks: number;
  syncedAt: string;
}

interface SpendRow {
  syncedAt: unknown;
  platform: string;
  accountId: string;
  accountTimezone: string | null;
  adId: string;
  adsetId: string | null;
  campaignId: string | null;
  date: string;
  currency: string;
  spendMinor: unknown;
  impressions: unknown;
  clicks: unknown;
}

const ORDER_KEY = `m."syncedAt", c."platform", c."externalAccountId", cr."externalAdId", m."date"`;

// The ordering tuple spans three tables (row identity is platform/account/ad/date), so this is raw
// SQL; ad_daily_metrics(tenantId, syncedAt) bounds the scan and only syncedAt ties are sorted.
export function adSpendQuery(tenantId: string, until: Date, after: string[] | null, limit: number) {
  const params: unknown[] = [tenantId, until];
  let seek = '';
  if (after) {
    const [at, platform, accountId, adId, date] = after;
    params.push(new Date(at), platform, accountId, adId, date);
    seek = ` AND m."syncedAt" >= $3 AND (${ORDER_KEY}) > ($3, $4, $5, $6, $7::date)`;
  }
  params.push(limit);
  const sql = `
    SELECT m."syncedAt" AS "syncedAt", c."platform" AS "platform", c."externalAccountId" AS "accountId",
           c."reportingTimezone" AS "accountTimezone", cr."externalAdId" AS "adId",
           cr."adsetExternalId" AS "adsetId", cr."campaignExternalId" AS "campaignId",
           to_char(m."date", 'YYYY-MM-DD') AS "date", m."currency" AS "currency",
           m."spendMinor" AS "spendMinor", m."impressions" AS "impressions", m."clicks" AS "clicks"
    FROM "ad_daily_metrics" m
    JOIN "ad_creatives" cr ON cr."id" = m."creativeId" AND cr."tenantId" = m."tenantId"
    JOIN "AdAccountConnection" c ON c."id" = cr."connectionId" AND c."tenantId" = m."tenantId"
    WHERE m."tenantId" = $1 AND m."syncedAt" <= $2${seek}
    ORDER BY ${ORDER_KEY}
    LIMIT $${params.length}`;
  return { sql, params };
}

function toSyncAdSpend(r: SpendRow): SyncAdSpend {
  const currency = r.currency.toUpperCase();
  return {
    platform: syncPlatform(r.platform),
    accountId: r.accountId,
    // The insights sync cuts days in UTC when the account reports no timezone.
    accountTimezone: r.accountTimezone || 'UTC',
    adId: r.adId,
    adsetId: r.adsetId ?? '',
    campaignId: r.campaignId ?? '',
    date: r.date,
    currency,
    spendMinor: toIsoMinor(Number(r.spendMinor), currency),
    impressions: Number(r.impressions),
    clicks: Number(r.clicks),
    syncedAt: utcDate(r.syncedAt).toISOString(),
  };
}

export async function readSyncAdSpend({ cursor, limit, now }: SyncPageArgs): Promise<SyncPage<SyncAdSpend>> {
  const after = cursor === undefined ? null : decodeCursor('ad-spend', cursor);
  const { sql, params } = adSpendQuery(getCurrentTenantId(), watermark(now), after, clampLimit(limit));
  const rows = await getBasePrisma().$queryRawUnsafe<SpendRow[]>(sql, ...params);
  if (rows.length === 0) return { items: [], nextCursor: null };
  const last = rows[rows.length - 1];
  return {
    items: rows.map(toSyncAdSpend),
    nextCursor: encodeCursor('ad-spend', [utcDate(last.syncedAt).toISOString(), last.platform, last.accountId, last.adId, last.date]),
  };
}
