import { getBasePrisma } from '@/lib/db';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { decodeCursor, encodeCursor } from './cursor';
import { clampLimit, utcDate, watermark, type SyncPage, type SyncPageArgs } from './common';
import { syncPlatform } from './attribution';

export type SyncAdLevel = 'campaign' | 'adset' | 'ad';

export interface SyncAdObject {
  platform: string;
  accountId: string;
  level: SyncAdLevel;
  id: string;
  parentId: string | null;
  name: string;
  updatedAt: string;
}

interface ObjectRow {
  updatedAt: unknown;
  id: string;
  platform: string;
  level: SyncAdLevel;
  accountId: string;
  parentId: string | null;
  name: string | null;
}

const ORDER_KEY = `"updatedAt", "id", "platform", "level"`;

// Campaigns and adsets are not stored on their own: each ad creative carries its campaign and adset,
// so every creative row yields up to three objects stamped with the creative's updatedAt. Ties on
// (updatedAt, id) are broken by (platform, level), which completes the object identity.
export function adObjectsQuery(tenantId: string, until: Date, after: string[] | null, limit: number) {
  const params: unknown[] = [tenantId, until];
  let seekArm = '';
  let seek = '';
  if (after) {
    const [at, id, platform, level] = after;
    params.push(new Date(at), id, platform, level);
    seekArm = ` AND cr."updatedAt" >= $3`;
    seek = `WHERE (${ORDER_KEY}) > ($3, $4, $5, $6)`;
  }
  params.push(limit);
  const from = `FROM "ad_creatives" cr
      JOIN "AdAccountConnection" c ON c."id" = cr."connectionId" AND c."tenantId" = cr."tenantId"
      WHERE cr."tenantId" = $1 AND cr."updatedAt" <= $2${seekArm}`;
  const sql = `
    WITH objs AS (
      SELECT c."platform", c."externalAccountId" AS "accountId", 'campaign'::text AS "level",
             cr."campaignExternalId" AS "id", NULL::text AS "parentId", cr."campaignName" AS "name", cr."updatedAt"
      ${from} AND cr."campaignExternalId" <> ''
      UNION ALL
      SELECT c."platform", c."externalAccountId", 'adset'::text,
             cr."adsetExternalId", NULLIF(cr."campaignExternalId", ''), cr."adsetName", cr."updatedAt"
      ${from} AND cr."adsetExternalId" <> ''
      UNION ALL
      SELECT c."platform", c."externalAccountId", 'ad'::text,
             cr."externalAdId", COALESCE(NULLIF(cr."adsetExternalId", ''), NULLIF(cr."campaignExternalId", '')), cr."name", cr."updatedAt"
      ${from} AND cr."externalAdId" <> ''
    )
    SELECT ${ORDER_KEY}, MIN("accountId") AS "accountId", MIN("parentId") AS "parentId", MIN("name") AS "name"
    FROM objs
    ${seek}
    GROUP BY ${ORDER_KEY}
    ORDER BY ${ORDER_KEY}
    LIMIT $${params.length}`;
  return { sql, params };
}

export async function readSyncAdObjects({ cursor, limit, now }: SyncPageArgs): Promise<SyncPage<SyncAdObject>> {
  const after = cursor === undefined ? null : decodeCursor('ad-objects', cursor);
  const { sql, params } = adObjectsQuery(getCurrentTenantId(), watermark(now), after, clampLimit(limit));
  const rows = await getBasePrisma().$queryRawUnsafe<ObjectRow[]>(sql, ...params);
  if (rows.length === 0) return { items: [], nextCursor: null };
  const last = rows[rows.length - 1];
  return {
    items: rows.map((r) => ({
      platform: syncPlatform(r.platform),
      accountId: r.accountId,
      level: r.level,
      id: r.id,
      parentId: r.parentId ?? null,
      name: r.name ?? '',
      updatedAt: utcDate(r.updatedAt).toISOString(),
    })),
    nextCursor: encodeCursor('ad-objects', [utcDate(last.updatedAt).toISOString(), last.id, last.platform, last.level]),
  };
}
