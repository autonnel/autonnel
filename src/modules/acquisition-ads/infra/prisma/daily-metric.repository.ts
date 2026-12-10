import { getCurrentTenantId } from '../../../../lib/tenant/context';
import type { AdDailyMetricRepositoryPort, DailyMetricUpsert } from '../../application/ports/outbound';

interface MetricDelegate {
  upsert(args: unknown): Promise<unknown>;
}

// Positional-parameter raw query (Prisma's $queryRawUnsafe). Raw SQL bypasses the tenant
// extension, so every statement carries the tenant id itself.
export type RawQuery = (sql: string, ...params: unknown[]) => Promise<unknown[]>;

// One statement per chunk: the rows travel as a single jsonb parameter, so the chunk size is
// bounded by statement size, not by Postgres's 65535 bind-parameter limit.
export const UPSERT_CHUNK_ROWS = 500;

const UPSERT_SQL = `INSERT INTO "ad_daily_metrics" AS t
    ("id", "tenantId", "creativeId", "date", "currency", "spendMinor", "impressions", "clicks",
     "linkClicks", "conversions", "initiateCheckout", "conversionValueMinor", "syncedAt")
  SELECT r."id", $1, r."creativeId", r."date"::date, r."currency", r."spendMinor", r."impressions", r."clicks",
     r."linkClicks", r."conversions", r."initiateCheckout", r."conversionValueMinor", now() AT TIME ZONE 'UTC'
  FROM jsonb_to_recordset($2::jsonb) AS r(
    "id" text, "creativeId" text, "date" text, "currency" text, "spendMinor" int, "impressions" int, "clicks" int,
    "linkClicks" int, "conversions" double precision, "initiateCheckout" double precision, "conversionValueMinor" int)
  ON CONFLICT ("tenantId", "creativeId", "date") DO UPDATE SET
    "currency" = EXCLUDED."currency",
    "spendMinor" = EXCLUDED."spendMinor",
    "impressions" = EXCLUDED."impressions",
    "clicks" = EXCLUDED."clicks",
    "linkClicks" = EXCLUDED."linkClicks",
    "conversions" = EXCLUDED."conversions",
    "initiateCheckout" = EXCLUDED."initiateCheckout",
    "conversionValueMinor" = EXCLUDED."conversionValueMinor",
    "syncedAt" = EXCLUDED."syncedAt"`;

export class PrismaAdDailyMetricRepository implements AdDailyMetricRepositoryPort {
  constructor(
    private readonly delegate: MetricDelegate,
    private readonly newId: () => string,
    private readonly raw?: RawQuery,
  ) {}

  // Upsert, never insert: platforms keep backfilling the current day's numbers, so a resync of the
  // same (creative, date) must overwrite the earlier value.
  async upsertMany(rows: DailyMetricUpsert[]): Promise<number> {
    if (this.raw) return this.upsertBatched(this.raw, dedupe(rows));
    let written = 0;
    for (const row of rows) {
      const date = new Date(`${row.date}T00:00:00.000Z`);
      const data = {
        currency: row.currency,
        spendMinor: row.spendMinor,
        impressions: row.impressions,
        clicks: row.clicks,
        linkClicks: row.linkClicks,
        conversions: row.conversions,
        initiateCheckout: row.initiateCheckout,
        conversionValueMinor: row.conversionValueMinor,
        syncedAt: new Date(),
      };
      // See creative.repository.ts: the tenant extension does not inject tenantId into an
      // upsert's `where`, so the composite key needs it here explicitly and it must not also
      // appear in `create`.
      await this.delegate.upsert({
        where: {
          tenantId_creativeId_date: { tenantId: getCurrentTenantId(), creativeId: row.creativeId, date },
        },
        create: { id: this.newId(), creativeId: row.creativeId, date, ...data },
        update: data,
      });
      written += 1;
    }
    return written;
  }

  private async upsertBatched(raw: RawQuery, rows: DailyMetricUpsert[]): Promise<number> {
    const tenantId = getCurrentTenantId();
    for (let i = 0; i < rows.length; i += UPSERT_CHUNK_ROWS) {
      const chunk = rows.slice(i, i + UPSERT_CHUNK_ROWS).map((row) => ({ id: this.newId(), ...row }));
      await raw(UPSERT_SQL, tenantId, JSON.stringify(chunk));
    }
    return rows.length;
  }
}

// ON CONFLICT cannot touch the same row twice in one statement; the per-row path let the last
// duplicate win, so this keeps that.
function dedupe(rows: DailyMetricUpsert[]): DailyMetricUpsert[] {
  const byKey = new Map<string, DailyMetricUpsert>();
  for (const row of rows) byKey.set(`${row.creativeId}\u0000${row.date}`, row);
  return [...byKey.values()];
}
