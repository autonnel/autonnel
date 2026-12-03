import { describe, it, expect, vi, beforeEach } from 'vitest';

const queryRawUnsafe = vi.fn();
const tenantDb = {
  adAccountConnection: { findMany: vi.fn() },
  adDailyMetric: { findMany: vi.fn() },
  adCreative: { findMany: vi.fn() },
};

vi.mock('../lib/db', () => ({ getBasePrisma: () => ({ $queryRawUnsafe: queryRawUnsafe }) }));
vi.mock('../modules/platform/infra/prisma-tenant-extension', () => ({ getTenantPrisma: () => tenantDb }));
vi.mock('../lib/tenant/context', () => ({ getCurrentTenantId: () => 'tA' }));

const { isUnknownTimeZoneError, readAdMetrics, readAdMetricsByHour } = await import('./plugin-read-port-ads');

// The shape Prisma's pg driver adapter raises for SET/AT TIME ZONE with a zone the server lacks.
function unknownZoneError(zone: string) {
  const message = `time zone "${zone}" not recognized`;
  return Object.assign(new Error('Raw query failed. Code: `22023`.'), {
    code: 'P2010',
    meta: { driverAdapterError: { name: 'DriverAdapterError', cause: { originalCode: '22023', originalMessage: message, kind: 'postgres', code: '22023', message } } },
  });
}

describe('isUnknownTimeZoneError', () => {
  it('recognizes the driver adapter error and a plain pg error, nothing else', () => {
    expect(isUnknownTimeZoneError(unknownZoneError('US/Pacific-New'))).toBe(true);
    expect(isUnknownTimeZoneError(Object.assign(new Error('time zone "X" not recognized'), { code: '22023' }))).toBe(true);
    expect(isUnknownTimeZoneError(Object.assign(new Error('invalid input syntax'), { code: '22023' }))).toBe(false);
    expect(isUnknownTimeZoneError(new Error('connection refused'))).toBe(false);
    expect(isUnknownTimeZoneError(null)).toBe(false);
  });
});

describe('unknown zone on the server', () => {
  beforeEach(() => {
    queryRawUnsafe.mockReset();
    queryRawUnsafe.mockImplementation(async (sql: string) => {
      if (sql.includes('AT TIME ZONE')) throw unknownZoneError('US/Pacific-New');
      return [{ connectionId: 'ny', date: '2026-11-22', hasSpend: true }];
    });
    tenantDb.adAccountConnection.findMany.mockResolvedValue([
      { id: 'ny', displayName: 'NY', reportingTimezone: 'America/New_York', platform: 'meta', externalAccountId: 'act_ny' },
    ]);
    tenantDb.adDailyMetric.findMany.mockResolvedValue([
      { creativeId: 'crNy', date: new Date('2026-11-22T00:00:00Z'), currency: 'USD', spendMinor: 600, impressions: 10, clicks: 2, linkClicks: 1 },
    ]);
    tenantDb.adCreative.findMany.mockResolvedValue([
      { id: 'crNy', connectionId: 'ny', externalAdId: 'ad_ny', name: 'Ad', campaignExternalId: null, campaignName: null, adsetExternalId: null, adsetName: null, autoFunnelId: null, manualFunnelId: null },
    ]);
  });

  it('adMetrics falls back to account days for every connection', async () => {
    const out = await readAdMetrics({ from: '2026-11-22', to: '2026-11-22', tz: 'US/Pacific-New' });
    expect(out.fallbackAccounts).toEqual([{ accountName: 'NY', accountTimezone: 'America/New_York' }]);
    expect(out.truncated).toBe(false);
    expect(out.rows.map((r) => [r.connectionId, r.date, r.dayZone, r.spendMinor])).toEqual([['ny', '2026-11-22', 'America/New_York', 600]]);
  });

  it('adMetricsByHour returns no rows and lists every connection', async () => {
    const out = await readAdMetricsByHour({ from: '2026-11-22', to: '2026-11-22', tz: 'US/Pacific-New' });
    expect(out).toEqual({ rows: [], truncated: false, fallbackAccounts: [{ accountName: 'NY', accountTimezone: 'America/New_York' }] });
  });

  it('still rethrows any other database error', async () => {
    queryRawUnsafe.mockImplementation(async () => {
      throw new Error('connection refused');
    });
    await expect(readAdMetrics({ from: '2026-11-22', to: '2026-11-22', tz: 'UTC' })).rejects.toThrow('connection refused');
  });
});
