import { getCurrentTenantId } from '../../../../lib/tenant/context';
import type { AdCreativeRepositoryPort, CreativeFormat, CreativeRow, CreativeUpsert, ThumbnailCandidate } from '../../application/ports/outbound';
import { UPSERT_CHUNK_ROWS, type RawQuery } from './daily-metric.repository';

const META_PLATFORMS = ['META', 'FACEBOOK'];

interface CreativeDelegate {
  upsert(args: unknown): Promise<any>;
  findMany(args: unknown): Promise<any[]>;
  findFirst(args: unknown): Promise<any | null>;
  update(args: unknown): Promise<unknown>;
}

function toRow(r: any): CreativeRow {
  return {
    id: r.id,
    connectionId: r.connectionId,
    platform: r.platform,
    externalAdId: r.externalAdId,
    name: r.name,
    status: r.status,
    campaignExternalId: r.campaignExternalId ?? null,
    campaignName: r.campaignName ?? null,
    adsetExternalId: r.adsetExternalId ?? null,
    adsetName: r.adsetName ?? null,
    destinationUrl: r.destinationUrl ?? null,
    normalizedPath: r.normalizedPath ?? null,
    autoFunnelId: r.autoFunnelId ?? null,
    manualFunnelId: r.manualFunnelId ?? null,
    matchState: r.matchState,
    lastSeenAt: new Date(r.lastSeenAt),
    creativeExternalId: r.creativeExternalId ?? null,
    format: (r.format ?? null) as CreativeFormat | null,
    headline: r.headline ?? null,
    body: r.body ?? null,
    thumbnailSourceUrl: r.thumbnailSourceUrl ?? null,
    thumbnailKey: r.thumbnailKey ?? null,
    thumbnailForCreativeId: r.thumbnailForCreativeId ?? null,
  };
}

// A row without creative content carries a null creativeSyncedAt, which tells the update to keep
// the stored content columns. manualFunnelId is never written, same as the per-row path.
const UPSERT_SQL = `INSERT INTO "ad_creatives" AS t
    ("id", "tenantId", "connectionId", "platform", "externalAdId", "name", "status", "campaignExternalId",
     "campaignName", "adsetExternalId", "adsetName", "destinationUrl", "normalizedPath", "autoFunnelId",
     "matchState", "lastSeenAt", "creativeExternalId", "format", "headline", "body", "thumbnailSourceUrl",
     "conversionPixelId", "creativeSyncedAt", "createdAt", "updatedAt")
  SELECT r."id", $1, $2, $3, r."externalAdId", r."name", r."status", r."campaignExternalId",
     r."campaignName", r."adsetExternalId", r."adsetName", r."destinationUrl", r."normalizedPath", r."autoFunnelId",
     r."matchState", r."lastSeenAt"::timestamptz AT TIME ZONE 'UTC', r."creativeExternalId", r."format", r."headline",
     r."body", r."thumbnailSourceUrl", r."conversionPixelId", CASE WHEN r."hasContent" THEN now() AT TIME ZONE 'UTC' END,
     now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC'
  FROM jsonb_to_recordset($4::jsonb) AS r(
    "id" text, "externalAdId" text, "name" text, "status" text, "campaignExternalId" text, "campaignName" text,
    "adsetExternalId" text, "adsetName" text, "destinationUrl" text, "normalizedPath" text, "autoFunnelId" text,
    "matchState" text, "lastSeenAt" text, "creativeExternalId" text, "format" text, "headline" text, "body" text,
    "thumbnailSourceUrl" text, "conversionPixelId" text, "hasContent" boolean)
  ON CONFLICT ("tenantId", "connectionId", "externalAdId") DO UPDATE SET
    "name" = EXCLUDED."name",
    "status" = EXCLUDED."status",
    "campaignExternalId" = EXCLUDED."campaignExternalId",
    "campaignName" = EXCLUDED."campaignName",
    "adsetExternalId" = EXCLUDED."adsetExternalId",
    "adsetName" = EXCLUDED."adsetName",
    "destinationUrl" = EXCLUDED."destinationUrl",
    "normalizedPath" = EXCLUDED."normalizedPath",
    "autoFunnelId" = EXCLUDED."autoFunnelId",
    "matchState" = EXCLUDED."matchState",
    "lastSeenAt" = EXCLUDED."lastSeenAt",
    "creativeExternalId" = CASE WHEN EXCLUDED."creativeSyncedAt" IS NULL THEN t."creativeExternalId" ELSE EXCLUDED."creativeExternalId" END,
    "format" = CASE WHEN EXCLUDED."creativeSyncedAt" IS NULL THEN t."format" ELSE EXCLUDED."format" END,
    "headline" = CASE WHEN EXCLUDED."creativeSyncedAt" IS NULL THEN t."headline" ELSE EXCLUDED."headline" END,
    "body" = CASE WHEN EXCLUDED."creativeSyncedAt" IS NULL THEN t."body" ELSE EXCLUDED."body" END,
    "thumbnailSourceUrl" = CASE WHEN EXCLUDED."creativeSyncedAt" IS NULL THEN t."thumbnailSourceUrl" ELSE EXCLUDED."thumbnailSourceUrl" END,
    "conversionPixelId" = COALESCE(EXCLUDED."conversionPixelId", t."conversionPixelId"),
    "creativeSyncedAt" = COALESCE(EXCLUDED."creativeSyncedAt", t."creativeSyncedAt"),
    "updatedAt" = EXCLUDED."updatedAt"
  RETURNING "id", "externalAdId"`;

export class PrismaAdCreativeRepository implements AdCreativeRepositoryPort {
  constructor(
    private readonly delegate: CreativeDelegate,
    private readonly newId: () => string,
    private readonly raw?: RawQuery,
  ) {}

  async upsertMany(connectionId: string, platform: string, rows: CreativeUpsert[]): Promise<Map<string, string>> {
    if (this.raw) return this.upsertBatched(this.raw, connectionId, platform, rows);
    const out = new Map<string, string>();
    for (const { creative, ...row } of rows) {
      const content = creative ? { ...creative, creativeSyncedAt: new Date() } : {};
      // The tenant extension only injects tenantId into `create` on an upsert, not into `where`
      // (see prisma-tenant-extension.ts), so the composite key needs it here explicitly. It must
      // NOT also be spread into `create` below, or it would collide with the extension's own
      // injection there.
      // manualFunnelId is absent from `update` on purpose: an operator assignment must survive
      // every resync, including one where the destination URL changed.
      const saved = await this.delegate.upsert({
        where: {
          tenantId_connectionId_externalAdId: {
            tenantId: getCurrentTenantId(),
            connectionId,
            externalAdId: row.externalAdId,
          },
        },
        create: {
          id: this.newId(),
          connectionId,
          platform,
          manualFunnelId: null,
          ...row,
          ...content,
        },
        update: {
          name: row.name,
          status: row.status,
          campaignExternalId: row.campaignExternalId,
          campaignName: row.campaignName,
          adsetExternalId: row.adsetExternalId,
          adsetName: row.adsetName,
          destinationUrl: row.destinationUrl,
          normalizedPath: row.normalizedPath,
          autoFunnelId: row.autoFunnelId,
          matchState: row.matchState,
          lastSeenAt: row.lastSeenAt,
          ...(row.conversionPixelId ? { conversionPixelId: row.conversionPixelId } : {}),
          ...content,
        },
      });
      out.set(row.externalAdId, saved.id);
    }
    return out;
  }

  private async upsertBatched(raw: RawQuery, connectionId: string, platform: string, rows: CreativeUpsert[]): Promise<Map<string, string>> {
    // ON CONFLICT cannot touch one row twice per statement; the last duplicate wins, as per row.
    const unique = [...new Map(rows.map((r) => [r.externalAdId, r])).values()];
    const tenantId = getCurrentTenantId();
    const out = new Map<string, string>();
    for (let i = 0; i < unique.length; i += UPSERT_CHUNK_ROWS) {
      const chunk = unique.slice(i, i + UPSERT_CHUNK_ROWS).map(({ creative, lastSeenAt, ...row }) => ({
        id: this.newId(),
        ...row,
        lastSeenAt: lastSeenAt.toISOString(),
        ...(creative ?? {}),
        hasContent: Boolean(creative),
      }));
      const saved = (await raw(UPSERT_SQL, tenantId, connectionId, platform, JSON.stringify(chunk))) as Array<{ id: string; externalAdId: string }>;
      for (const r of saved) out.set(r.externalAdId, r.id);
    }
    return out;
  }

  async pixelForAd(externalAdId: string): Promise<string | null> {
    const row = await this.delegate.findFirst({
      where: { platform: { in: META_PLATFORMS }, externalAdId, conversionPixelId: { not: null } },
      orderBy: { lastSeenAt: 'desc' },
    });
    return row?.conversionPixelId ?? null;
  }

  async listByConnection(connectionId: string): Promise<CreativeRow[]> {
    const rows = await this.delegate.findMany({ where: { connectionId } });
    return rows.map(toRow);
  }

  async findById(creativeId: string): Promise<CreativeRow | null> {
    const row = await this.delegate.findFirst({ where: { id: creativeId } });
    return row ? toRow(row) : null;
  }

  async setManualFunnel(creativeId: string, funnelId: string | null): Promise<void> {
    await this.delegate.update({ where: { id: creativeId }, data: { manualFunnelId: funnelId } });
  }

  async setAutoFunnel(creativeId: string, funnelId: string): Promise<void> {
    await this.delegate.update({ where: { id: creativeId }, data: { autoFunnelId: funnelId, matchState: 'MATCHED' } });
  }

  async listThumbnailCandidates(args: { creativeIds: string[] }): Promise<ThumbnailCandidate[]> {
    const rows = await this.delegate.findMany({
      where: { id: { in: args.creativeIds }, thumbnailSourceUrl: { not: null }, creativeExternalId: { not: null } },
    });
    return rows
      .filter((r) => !r.thumbnailKey || r.thumbnailForCreativeId !== r.creativeExternalId)
      .map((r) => ({
        id: r.id,
        connectionId: r.connectionId,
        externalAdId: r.externalAdId,
        creativeExternalId: r.creativeExternalId,
        thumbnailSourceUrl: r.thumbnailSourceUrl,
      }));
  }

  async saveThumbnail(id: string, key: string, forCreativeId: string): Promise<void> {
    await this.delegate.update({ where: { id }, data: { thumbnailKey: key, thumbnailForCreativeId: forCreativeId } });
  }
}
