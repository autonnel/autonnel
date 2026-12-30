// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getBasePrisma } from '@/lib/db';
import { runWithTenant } from '@/lib/tenant/context';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import type { CreativeUpsert, DailyMetricUpsert } from '../../application/ports/outbound';
import { PrismaAdCreativeRepository } from './creative.repository';
import { PrismaAdDailyMetricRepository } from './daily-metric.repository';

// Runs the batched SQL against a local database: LOCAL_DB=<connection string> pnpm vitest run <this file>.
const LOCAL_DB = process.env.LOCAL_DB;
const TENANT = 'ads-batch-db-test';
let seq = 0;
const newId = () => `abt-${Date.now()}-${(seq += 1)}`;
const raw = (sql: string, ...params: unknown[]) => getBasePrisma().$queryRawUnsafe<unknown[]>(sql, ...params);

const clear = async () => {
  await getBasePrisma().$executeRawUnsafe(`DELETE FROM "ad_daily_metrics" WHERE "tenantId" = $1`, TENANT);
  await getBasePrisma().$executeRawUnsafe(`DELETE FROM "ad_creatives" WHERE "tenantId" = $1`, TENANT);
};

function creative(externalAdId: string, overrides: Partial<CreativeUpsert> = {}): CreativeUpsert {
  return {
    externalAdId,
    name: `Ad ${externalAdId}`,
    status: 'ACTIVE',
    campaignExternalId: 'c1',
    campaignName: 'Campaign',
    adsetExternalId: 's1',
    adsetName: 'Ad set',
    destinationUrl: 'https://shop.test/lp',
    normalizedPath: '/lp',
    autoFunnelId: null,
    matchState: 'UNMATCHED',
    lastSeenAt: new Date('2026-12-10T12:00:00.000Z'),
    ...overrides,
  };
}

function metric(creativeId: string, date: string, spendMinor: number): DailyMetricUpsert {
  return {
    creativeId,
    date,
    currency: 'USD',
    spendMinor,
    impressions: 100,
    clicks: 10,
    linkClicks: null,
    conversions: 1.5,
    initiateCheckout: null,
    conversionValueMinor: 900,
  };
}

const pick = (r: any) => ({
  externalAdId: r.externalAdId,
  name: r.name,
  manualFunnelId: r.manualFunnelId,
  lastSeenAt: r.lastSeenAt.toISOString(),
  creativeExternalId: r.creativeExternalId,
  format: r.format,
  headline: r.headline,
  hasSyncedAt: r.creativeSyncedAt !== null,
});

describe.skipIf(!LOCAL_DB)('batched ad upserts on a real database', () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = LOCAL_DB;
    await clear();
  });
  afterAll(clear);

  it('writes the same creatives as the per-row path and keeps content and manual funnels', async () => {
    await runWithTenant(TENANT, async () => {
      const db = getTenantPrisma() as any;
      const perRow = new PrismaAdCreativeRepository(db.adCreative, newId);
      const batched = new PrismaAdCreativeRepository(db.adCreative, newId, raw);
      const content = { creativeExternalId: 'cr1', format: 'image' as const, headline: 'H', body: 'B', thumbnailSourceUrl: 'https://img.test/1.jpg' };

      const first = await perRow.upsertMany('conn-a', 'META', [creative('a1', { creative: content }), creative('a2')]);
      const second = await batched.upsertMany('conn-b', 'META', [creative('a1', { creative: content, conversionPixelId: 'px1' }), creative('a2')]);
      const rowsA = await db.adCreative.findMany({ where: { connectionId: 'conn-a' }, orderBy: { externalAdId: 'asc' } });
      const rowsB = await db.adCreative.findMany({ where: { connectionId: 'conn-b' }, orderBy: { externalAdId: 'asc' } });
      expect(rowsB.map(pick)).toEqual(rowsA.map(pick));
      expect([...second.keys()].sort()).toEqual([...first.keys()].sort());
      expect(rowsB.every((r: any) => r.tenantId === TENANT)).toBe(true);

      const a1 = second.get('a1')!;
      await db.adCreative.update({ where: { id: a1 }, data: { manualFunnelId: 'f-manual' } });
      const again = await batched.upsertMany('conn-b', 'META', [
        creative('a1', { name: 'Renamed', creative: undefined }),
        creative('a1', { name: 'Renamed twice' }),
        creative('a3', { creative: null }),
      ]);
      expect(again.get('a1')).toBe(a1);
      const updated = await db.adCreative.findFirst({ where: { id: a1 } });
      expect(updated).toMatchObject({ name: 'Renamed twice', manualFunnelId: 'f-manual', creativeExternalId: 'cr1', headline: 'H' });
      expect(updated.creativeSyncedAt).not.toBeNull();
      expect(updated.conversionPixelId).toBe('px1');
      expect(await batched.pixelForAd('a1')).toBe('px1');
      expect(await batched.pixelForAd('a2')).toBeNull();
      const a3 = await db.adCreative.findFirst({ where: { id: again.get('a3') } });
      expect(a3).toMatchObject({ connectionId: 'conn-b', platform: 'META', creativeExternalId: null, creativeSyncedAt: null });
    });
  });

  it('upserts daily metrics in one statement, overwriting earlier values', async () => {
    await runWithTenant(TENANT, async () => {
      const db = getTenantPrisma() as any;
      const ids = await new PrismaAdCreativeRepository(db.adCreative, newId, raw).upsertMany('conn-m', 'META', [creative('m1'), creative('m2')]);
      const repo = new PrismaAdDailyMetricRepository(db.adDailyMetric, newId, raw);
      const m1 = ids.get('m1')!;
      const m2 = ids.get('m2')!;
      const many = Array.from({ length: 1200 }, (_, i) => metric(i % 2 ? m1 : m2, new Date(Date.UTC(2023, 0, 1) + Math.floor(i / 2) * 86_400_000).toISOString().slice(0, 10), i));
      expect(await repo.upsertMany(many)).toBe(1200);
      expect(await db.adDailyMetric.count({ where: { creativeId: { in: [m1, m2] } } })).toBe(1200);

      const before = await db.adDailyMetric.findFirst({ where: { creativeId: m1, date: new Date('2023-01-01T00:00:00.000Z') } });
      await repo.upsertMany([metric(m1, '2023-01-01', 5), metric(m1, '2023-01-01', 777)]);
      const after = await db.adDailyMetric.findFirst({ where: { creativeId: m1, date: new Date('2023-01-01T00:00:00.000Z') } });
      expect(after).toMatchObject({ id: before.id, spendMinor: 777, currency: 'USD', linkClicks: null, conversions: 1.5, conversionValueMinor: 900 });
      expect(Math.abs(after.syncedAt.getTime() - Date.now())).toBeLessThan(60_000);
      expect(await db.adDailyMetric.count({ where: { creativeId: { in: [m1, m2] } } })).toBe(1200);
    });
  });
});
