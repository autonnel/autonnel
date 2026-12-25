import { getBasePrisma } from '@/lib/db';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { decodeCursor, encodeCursor } from './cursor';
import { clampLimit, type SyncPage, type SyncPageArgs } from './common';

export interface SyncTagValue {
  kind: 'campaign' | 'funnel';
  id: string;
  // null when the campaign's ads point at funnels with different values.
  value: string | null;
  conflict: boolean;
}

export class UnknownSyncTagKeyError extends Error {
  constructor() {
    super('Unknown single-value tag key');
    this.name = 'UnknownSyncTagKeyError';
  }
}

// Setting a tag touches no timestamp of the funnel, ad or order, so this is a full snapshot ordered
// by (kind, id) instead of an incremental stream.
export function tagValuesQuery(tenantId: string, keyId: string, after: string[] | null, limit: number) {
  const params: unknown[] = [tenantId, keyId];
  let seek = '';
  if (after) {
    params.push(...after);
    seek = 'WHERE ("kind", "id") > ($3, $4)';
  }
  params.push(limit);
  const sql = `
    WITH tagged AS (
      SELECT a."funnelId", a."valueId", v."value"
      FROM "tag_assignments" a
      JOIN "tag_values" v ON v."id" = a."valueId"
      WHERE a."tenantId" = $1 AND a."keyId" = $2 AND a."funnelId" IS NOT NULL
    ), items AS (
      SELECT 'campaign'::text AS "kind", cr."campaignExternalId" AS "id", MIN(t."value") AS "value",
             COUNT(DISTINCT t."valueId") > 1 AS "conflict"
      FROM "ad_creatives" cr
      JOIN tagged t ON t."funnelId" = COALESCE(cr."manualFunnelId", cr."autoFunnelId")
      WHERE cr."tenantId" = $1 AND cr."campaignExternalId" <> ''
      GROUP BY cr."campaignExternalId"
      UNION ALL
      SELECT 'funnel'::text, t."funnelId", t."value", false FROM tagged t
    )
    SELECT "kind", "id", "value", "conflict" FROM items
    ${seek}
    ORDER BY "kind", "id"
    LIMIT $${params.length}`;
  return { sql, params };
}

export async function readSyncTagValues({ key, cursor, limit }: SyncPageArgs & { key: string }): Promise<SyncPage<SyncTagValue>> {
  const after = cursor === undefined ? null : decodeCursor('tag-values', cursor);
  const tagKey = await getTenantPrisma().tagKey.findFirst({ where: { normalized: key.trim().toLowerCase() }, select: { id: true, multi: true } });
  if (!tagKey || tagKey.multi) throw new UnknownSyncTagKeyError();
  const { sql, params } = tagValuesQuery(getCurrentTenantId(), tagKey.id, after, clampLimit(limit));
  const rows = await getBasePrisma().$queryRawUnsafe<Array<SyncTagValue & { value: string }>>(sql, ...params);
  if (rows.length === 0) return { items: [], nextCursor: null };
  const last = rows[rows.length - 1];
  return {
    items: rows.map((r) => ({ kind: r.kind, id: r.id, value: r.conflict ? null : r.value, conflict: r.conflict })),
    nextCursor: encodeCursor('tag-values', [last.kind, last.id]),
  };
}
