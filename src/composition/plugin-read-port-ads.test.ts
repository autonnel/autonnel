import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Client } from 'pg';
import { runWithTenant } from '../lib/tenant/context';
import { getBasePrisma } from '../lib/db';
import { getStorageContext } from '../lib/config/storage';
import { assertTimeZone, coveredConnectionIds, fallbackAccountsOf, readAdCountryMetrics, readAdCreatives, readAdMetrics, readAdMetricsByHour } from './plugin-read-port-ads';

vi.mock('../lib/config/storage', () => ({ getStorageContext: vi.fn() }));

describe('assertTimeZone', () => {
  it('accepts IANA names', () => {
    for (const tz of ['UTC', 'Asia/Shanghai', 'America/Argentina/Buenos_Aires', 'Etc/GMT+5']) expect(() => assertTimeZone(tz)).not.toThrow();
  });
  it('rejects unknown zones and raw offsets', () => {
    for (const tz of ['Mars/Olympus', '+05:30', "UTC'; DROP TABLE x; --", '']) expect(() => assertTimeZone(tz)).toThrow(/time zone/i);
  });
});

describe('coveredConnectionIds', () => {
  const connections = [
    { id: 'a', accountName: 'A', accountTimezone: 'America/New_York' },
    { id: 'b', accountName: 'B', accountTimezone: 'America/New_York' },
    { id: 'c', accountName: 'C', accountTimezone: null },
    { id: 'd', accountName: 'D', accountTimezone: 'Not/AZone' },
    { id: 'e', accountName: 'E', accountTimezone: 'UTC' },
  ];
  const days = [
    { connectionId: 'a', date: '2026-11-01', hasSpend: true },
    { connectionId: 'a', date: '2026-11-02', hasSpend: false },
    { connectionId: 'b', date: '2026-11-01', hasSpend: true },
    { connectionId: 'b', date: '2026-11-02', hasSpend: true },
    { connectionId: 'c', date: '2026-11-01', hasSpend: true },
    { connectionId: 'd', date: '2026-11-01', hasSpend: true },
  ];
  const hourlyDays = [
    { connectionId: 'a', date: '2026-11-01' },
    { connectionId: 'b', date: '2026-11-01' },
    { connectionId: 'c', date: '2026-11-01' },
    { connectionId: 'd', date: '2026-11-01' },
  ];

  it('covers a connection when every spend day has hourly rows, ignoring zero-spend days', () => {
    expect(coveredConnectionIds(connections, days, hourlyDays)).toEqual(new Set(['a', 'e']));
  });

  it('lists uncovered connections that have daily rows as fallback accounts', () => {
    const covered = coveredConnectionIds(connections, days, hourlyDays);
    expect(fallbackAccountsOf(connections, days, covered)).toEqual([
      { accountName: 'B', accountTimezone: 'America/New_York' },
      { accountName: 'C', accountTimezone: null },
      { accountName: 'D', accountTimezone: 'Not/AZone' },
    ]);
  });
});

// SQL against a throwaway database on a real Postgres server. Set AUTONNEL_TEST_PG_URL to a server URL
// whose user may create databases (no database path), e.g. postgresql://postgres:pw@127.0.0.1:34321.
const serverUrl = process.env.AUTONNEL_TEST_PG_URL;

describe.skipIf(!serverUrl)('ad read port SQL (Postgres)', () => {
  const dbName = `autonnel_test_${randomBytes(4).toString('hex')}`;
  const admin = () => new Client({ connectionString: `${serverUrl}/postgres` });
  const asA = <T>(fn: () => Promise<T>) => runWithTenant('tA', fn);

  beforeAll(async () => {
    const c = admin();
    await c.connect();
    await c.query(`CREATE DATABASE ${dbName}`);
    // A non-UTC session zone proves the SQL never depends on it.
    await c.query(`ALTER DATABASE ${dbName} SET timezone TO 'America/Denver'`);
    await c.end();
    process.env.DATABASE_URL = `${serverUrl}/${dbName}`;
    execSync('npx prisma db push', { env: { ...process.env }, stdio: 'pipe' });
  }, 60_000);

  afterAll(async () => {
    await getBasePrisma().$disconnect();
    const c = admin();
    await c.connect();
    await c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await c.end();
  });

  const db = () => getBasePrisma();
  const now = new Date('2026-11-23T00:00:00Z');
  let seq = 0;
  const id = (p: string) => `${p}${++seq}`;

  async function connection(cid: string, tz: string | null, tenantId = 'tA', name: string | null = cid.toUpperCase()) {
    await db().adAccountConnection.create({
      data: {
        id: cid, tenantId, platform: 'meta', externalAccountId: `act_${cid}`, displayName: name, status: 'ACTIVE',
        accessToken: {}, refreshToken: {}, accessTokenExpiresAt: now, grantedScopes: [], requiredScopes: [], reportingTimezone: tz,
      },
    });
  }
  async function creative(crid: string, cid: string, tenantId = 'tA') {
    await db().adCreative.create({
      data: {
        id: crid, tenantId, connectionId: cid, platform: 'meta', externalAdId: `ad_${crid}`, name: `Ad ${crid}`, status: 'ACTIVE',
        campaignExternalId: 'cp1', campaignName: 'Camp', adsetExternalId: 'as1', adsetName: 'Set', autoFunnelId: 'f1',
        matchState: 'MATCHED', lastSeenAt: now,
      },
    });
  }
  async function daily(crid: string, date: string, spendMinor: number, tenantId = 'tA', linkClicks: number | null = 1) {
    await db().adDailyMetric.create({
      data: { id: id('d'), tenantId, creativeId: crid, date: new Date(`${date}T00:00:00Z`), currency: 'USD', spendMinor, impressions: 10, clicks: 2, linkClicks, conversions: 0, syncedAt: now },
    });
  }
  async function hourly(crid: string, hourStart: string, spendMinor: number, tenantId = 'tA', linkClicks: number | null = 1) {
    await db().adHourlyMetric.create({
      data: { id: id('h'), tenantId, creativeId: crid, hourStart: new Date(hourStart), currency: 'USD', spendMinor, impressions: 10, clicks: 2, linkClicks, syncedAt: now },
    });
  }
  async function country(crid: string, date: string, code: string, spendMinor: number) {
    await db().adDailyCountryMetric.create({
      data: { id: id('k'), tenantId: 'tA', creativeId: crid, date: new Date(`${date}T00:00:00Z`), country: code, currency: 'USD', spendMinor, impressions: 5, clicks: 1, linkClicks: null, syncedAt: now },
    });
  }

  beforeEach(async () => {
    await db().adHourlyMetric.deleteMany({});
    await db().adDailyCountryMetric.deleteMany({});
    await db().adDailyMetric.deleteMany({});
    await db().adCreative.deleteMany({});
    await db().adAccountConnection.deleteMany({});
  });

  // A covered New York account: 2026-11-22 New York spend in three hours.
  async function seedCoveredNewYork() {
    await connection('ny', 'America/New_York');
    await creative('crNy', 'ny');
    await daily('crNy', '2026-11-22', 600);
    await hourly('crNy', '2026-11-22T15:00:00Z', 100);
    await hourly('crNy', '2026-11-22T23:00:00Z', 200);
    await hourly('crNy', '2026-11-23T01:00:00Z', 300);
  }

  it('without tz returns daily rows with dayZone = account timezone and no fallback accounts', async () => {
    await seedCoveredNewYork();
    const out = await asA(() => readAdMetrics({ from: '2026-11-22', to: '2026-11-23' }));
    expect(out).toEqual({
      truncated: false,
      fallbackAccounts: [],
      rows: [{
        connectionId: 'ny', platform: 'meta', accountId: 'act_ny', accountName: 'NY', accountTimezone: 'America/New_York',
        currency: 'USD', date: '2026-11-22', dayZone: 'America/New_York', campaignId: 'cp1', campaignName: 'Camp', adsetId: 'as1',
        adsetName: 'Set', adId: 'ad_crNy', adName: 'Ad crNy', funnelId: 'f1', spendMinor: 600, impressions: 10, clicks: 2, linkClicks: 1,
      }],
    });
  });

  it('re-cuts a covered connection on the viewer timezone', async () => {
    await seedCoveredNewYork();
    const out = await asA(() => readAdMetrics({ from: '2026-11-22', to: '2026-11-23', tz: 'Asia/Shanghai' }));
    expect(out.fallbackAccounts).toEqual([]);
    expect(out.truncated).toBe(false);
    expect(out.rows.map((r) => [r.date, r.dayZone, r.spendMinor, r.impressions, r.clicks, r.linkClicks, r.adId, r.accountTimezone])).toEqual([
      ['2026-11-22', 'Asia/Shanghai', 100, 10, 2, 1, 'ad_crNy', 'America/New_York'],
      ['2026-11-23', 'Asia/Shanghai', 500, 20, 4, 2, 'ad_crNy', 'America/New_York'],
    ]);
  });

  it('only includes hours inside the viewer days of the range', async () => {
    await seedCoveredNewYork();
    const out = await asA(() => readAdMetrics({ from: '2026-11-23', to: '2026-11-23', tz: 'Asia/Shanghai' }));
    expect(out.rows.map((r) => [r.date, r.spendMinor])).toEqual([['2026-11-23', 500]]);
  });

  it('keeps null linkClicks null after summing', async () => {
    await connection('tt', 'UTC');
    await creative('crTt', 'tt');
    await daily('crTt', '2026-11-22', 30, 'tA', null);
    await hourly('crTt', '2026-11-22T01:00:00Z', 10, 'tA', null);
    await hourly('crTt', '2026-11-22T02:00:00Z', 20, 'tA', null);
    const out = await asA(() => readAdMetrics({ from: '2026-11-22', to: '2026-11-22', tz: 'UTC' }));
    expect(out.rows.map((r) => [r.date, r.spendMinor, r.linkClicks])).toEqual([['2026-11-22', 30, null]]);
  });

  it('places a bucket straddling a half-hour zone midnight on the day containing its start', async () => {
    await connection('lon', 'Europe/London');
    await creative('crLon', 'lon');
    await daily('crLon', '2026-11-22', 30);
    // Asia/Kolkata midnight of 2026-11-23 is 2026-11-22T18:30Z; the 18:00Z bucket starts at 23:30 on the 22nd.
    await hourly('crLon', '2026-11-22T18:00:00Z', 10);
    await hourly('crLon', '2026-11-22T19:00:00Z', 20);
    const both = await asA(() => readAdMetrics({ from: '2026-11-22', to: '2026-11-23', tz: 'Asia/Kolkata' }));
    expect(both.rows.map((r) => [r.date, r.spendMinor])).toEqual([['2026-11-22', 10], ['2026-11-23', 20]]);
    const second = await asA(() => readAdMetrics({ from: '2026-11-23', to: '2026-11-23', tz: 'Asia/Kolkata' }));
    expect(second.rows.map((r) => [r.date, r.spendMinor])).toEqual([['2026-11-23', 20]]);
    const hours = await asA(() => readAdMetricsByHour({ from: '2026-11-22', to: '2026-11-23', tz: 'Asia/Kolkata' }));
    expect(hours.rows.map((r) => [r.hour, r.spendMinor])).toEqual([[0, 20], [23, 10]]);
  });

  it('falls back to daily rows for a connection missing hourly rows on a spend day, and for a null timezone', async () => {
    await seedCoveredNewYork();
    await connection('gap', 'America/Los_Angeles', 'tA', 'Gap');
    await creative('crGap', 'gap');
    await daily('crGap', '2026-11-22', 70);
    await daily('crGap', '2026-11-23', 80);
    await hourly('crGap', '2026-11-22T20:00:00Z', 70);
    await connection('notz', null, 'tA', 'NoTz');
    await creative('crNoTz', 'notz');
    await daily('crNoTz', '2026-11-22', 5);
    await hourly('crNoTz', '2026-11-22T05:00:00Z', 5);

    const out = await asA(() => readAdMetrics({ from: '2026-11-22', to: '2026-11-23', tz: 'Asia/Shanghai' }));
    expect(out.fallbackAccounts).toEqual([
      { accountName: 'Gap', accountTimezone: 'America/Los_Angeles' },
      { accountName: 'NoTz', accountTimezone: null },
    ]);
    expect(out.rows.map((r) => [r.connectionId, r.date, r.dayZone, r.spendMinor])).toEqual([
      ['gap', '2026-11-22', 'America/Los_Angeles', 70],
      ['notz', '2026-11-22', null, 5],
      ['ny', '2026-11-22', 'Asia/Shanghai', 100],
      ['gap', '2026-11-23', 'America/Los_Angeles', 80],
      ['ny', '2026-11-23', 'Asia/Shanghai', 500],
    ]);
  });

  it('checks coverage on account days, not viewer days', async () => {
    // New York day 2026-11-22 spans 2026-11-22T05:00Z..2026-11-23T05:00Z; an hour on 2026-11-22T03:00Z is the 21st there.
    await connection('ny2', 'America/New_York');
    await creative('crNy2', 'ny2');
    await daily('crNy2', '2026-11-22', 10);
    await hourly('crNy2', '2026-11-22T03:00:00Z', 10);
    const out = await asA(() => readAdMetrics({ from: '2026-11-22', to: '2026-11-22', tz: 'UTC' }));
    expect(out.fallbackAccounts).toEqual([{ accountName: 'NY2', accountTimezone: 'America/New_York' }]);
    expect(out.rows.map((r) => [r.date, r.dayZone, r.spendMinor])).toEqual([['2026-11-22', 'America/New_York', 10]]);
  });

  it('checks coverage on the account day before the range when the viewer is ahead of the account', async () => {
    // Shanghai 2026-11-22 is 2026-11-21T16:00Z..2026-11-22T16:00Z, which starts on Los Angeles 2026-11-21.
    await connection('la', 'America/Los_Angeles', 'tA', 'LA');
    await creative('crLa', 'la');
    await daily('crLa', '2026-11-21', 50);
    await daily('crLa', '2026-11-22', 70);
    await hourly('crLa', '2026-11-22T20:00:00Z', 70);
    const out = await asA(() => readAdMetrics({ from: '2026-11-22', to: '2026-11-22', tz: 'Asia/Shanghai' }));
    expect(out.fallbackAccounts).toEqual([{ accountName: 'LA', accountTimezone: 'America/Los_Angeles' }]);
    expect(out.rows.map((r) => [r.date, r.dayZone, r.spendMinor])).toEqual([['2026-11-22', 'America/Los_Angeles', 70]]);
  });

  it('checks coverage on the account day after the range when the viewer is behind the account', async () => {
    // Los Angeles 2026-11-22 ends at 2026-11-23T08:00Z, which is Shanghai 2026-11-23.
    await connection('sh', 'Asia/Shanghai', 'tA', 'SH');
    await creative('crSh', 'sh');
    await daily('crSh', '2026-11-22', 40);
    await hourly('crSh', '2026-11-22T02:00:00Z', 40);
    await daily('crSh', '2026-11-23', 30);
    const out = await asA(() => readAdMetrics({ from: '2026-11-22', to: '2026-11-22', tz: 'America/Los_Angeles' }));
    expect(out.fallbackAccounts).toEqual([{ accountName: 'SH', accountTimezone: 'Asia/Shanghai' }]);
    expect(out.rows.map((r) => [r.date, r.dayZone, r.spendMinor])).toEqual([['2026-11-22', 'Asia/Shanghai', 40]]);
  });

  it('falls back to account days when Postgres does not know a zone Intl accepts', async () => {
    await seedCoveredNewYork();
    const out = await asA(() => readAdMetrics({ from: '2026-11-22', to: '2026-11-23', tz: 'US/Pacific-New' }));
    expect(out.fallbackAccounts).toEqual([{ accountName: 'NY', accountTimezone: 'America/New_York' }]);
    expect(out.rows.map((r) => [r.date, r.dayZone, r.spendMinor])).toEqual([['2026-11-22', 'America/New_York', 600]]);
    const hours = await asA(() => readAdMetricsByHour({ from: '2026-11-22', to: '2026-11-23', tz: 'US/Pacific-New' }));
    expect(hours).toEqual({ rows: [], truncated: false, fallbackAccounts: [{ accountName: 'NY', accountTimezone: 'America/New_York' }] });
  });

  it('never reads another tenant', async () => {
    await seedCoveredNewYork();
    await connection('other', 'UTC', 'tB');
    await creative('crOther', 'other', 'tB');
    await daily('crOther', '2026-11-22', 999, 'tB');
    await hourly('crOther', '2026-11-22T10:00:00Z', 999, 'tB');
    await hourly('crNy', '2026-11-22T16:00:00Z', 999, 'tB');
    const out = await asA(() => readAdMetrics({ from: '2026-11-22', to: '2026-11-23', tz: 'Asia/Shanghai' }));
    expect(out.rows.every((r) => r.connectionId === 'ny')).toBe(true);
    const hours = await asA(() => readAdMetricsByHour({ from: '2026-11-22', to: '2026-11-23', tz: 'Asia/Shanghai' }));
    expect(hours.rows.every((r) => r.connectionId === 'ny')).toBe(true);
    expect(hours.rows.reduce((s, r) => s + r.spendMinor, 0)).toBe(600);
  });

  it('adMetricsByHour sums a covered ad per viewer hour of day and lists uncovered connections', async () => {
    await seedCoveredNewYork();
    await daily('crNy', '2026-11-23', 50);
    await hourly('crNy', '2026-11-23T15:00:00Z', 50);
    await connection('gap', 'America/Los_Angeles', 'tA', 'Gap');
    await creative('crGap', 'gap');
    await daily('crGap', '2026-11-22', 70);

    const out = await asA(() => readAdMetricsByHour({ from: '2026-11-22', to: '2026-11-23', tz: 'Asia/Shanghai' }));
    expect(out.truncated).toBe(false);
    expect(out.fallbackAccounts).toEqual([{ accountName: 'Gap', accountTimezone: 'America/Los_Angeles' }]);
    expect(out.rows).toEqual([
      expect.objectContaining({ hour: 7, adId: 'ad_crNy', connectionId: 'ny', currency: 'USD', spendMinor: 200, impressions: 10, clicks: 2, linkClicks: 1 }),
      expect.objectContaining({ hour: 9, adId: 'ad_crNy', spendMinor: 300 }),
      expect.objectContaining({ hour: 23, adId: 'ad_crNy', spendMinor: 150, impressions: 20 }),
    ]);
    expect(out.rows[0]).not.toHaveProperty('date');
    expect(out.rows[0]).not.toHaveProperty('dayZone');
  });

  it('rejects an unknown viewer timezone', async () => {
    await expect(asA(() => readAdMetrics({ from: '2026-11-22', to: '2026-11-23', tz: 'Mars/Olympus' }))).rejects.toThrow(/time zone/i);
    await expect(asA(() => readAdMetricsByHour({ from: '2026-11-22', to: '2026-11-23', tz: '+08:00' }))).rejects.toThrow(/time zone/i);
  });

  it('adCountryMetrics returns account-day rows with country', async () => {
    await seedCoveredNewYork();
    await country('crNy', '2026-11-22', 'US', 400);
    await country('crNy', '2026-11-22', 'ZZ', 200);
    await country('crNy', '2026-11-25', 'US', 1);
    const out = await asA(() => readAdCountryMetrics({ from: '2026-11-22', to: '2026-11-23' }));
    expect(out.truncated).toBe(false);
    expect(out.rows.map((r) => [r.date, r.dayZone, r.country, r.spendMinor, r.adId, r.linkClicks])).toEqual([
      ['2026-11-22', 'America/New_York', 'US', 400, 'ad_crNy', null],
      ['2026-11-22', 'America/New_York', 'ZZ', 200, 'ad_crNy', null],
    ]);
  });

  describe('readAdCreatives', () => {
    const storage = (withS3: boolean) =>
      vi.mocked(getStorageContext).mockResolvedValue({ s3Config: withS3 ? ({} as never) : null, staticDomain: null, primaryDomain: null, staticBase: 'https://static.example.com' });
    const setCreative = (crid: string, data: Record<string, unknown>) => db().adCreative.update({ where: { id: crid }, data });

    it('rejects more than 1000 ids and returns [] for none', async () => {
      await expect(asA(() => readAdCreatives({ adIds: Array.from({ length: 1001 }, (_, i) => `x${i}`) }))).rejects.toThrow('adCreatives accepts at most 1000 ids');
      expect(await asA(() => readAdCreatives({ adIds: [] }))).toEqual([]);
    });

    it('picks the most recently seen creative when an ad id is in two connections', async () => {
      await connection('c1', null);
      await connection('c2', null);
      await creative('crA', 'c1');
      await creative('crB', 'c2');
      await db().adCreative.updateMany({ where: { id: { in: ['crA', 'crB'] } }, data: { externalAdId: 'same' } });
      await setCreative('crA', { headline: 'old', lastSeenAt: new Date('2026-11-01T00:00:00Z') });
      await setCreative('crB', { headline: 'new', lastSeenAt: new Date('2026-11-20T00:00:00Z') });
      const rows = await asA(() => readAdCreatives({ adIds: ['same'] }));
      expect(rows).toEqual([{ platform: 'meta', adId: 'same', format: null, headline: 'new', body: null, thumbnailUrl: null }]);
    });

    it('builds the thumbnail URL from the stored copy, the source URL or nothing', async () => {
      await connection('c1', null);
      await creative('crK', 'c1');
      await creative('crS', 'c1');
      await creative('crN', 'c1');
      await setCreative('crK', { thumbnailKey: 'ad-creatives/c1/a.jpg', thumbnailSourceUrl: 'https://cdn.meta/a.jpg', format: 'IMAGE' });
      await setCreative('crS', { thumbnailSourceUrl: 'https://cdn.meta/s.jpg' });
      const ids = ['ad_crK', 'ad_crS', 'ad_crN'];
      const byId = async () => Object.fromEntries((await asA(() => readAdCreatives({ adIds: ids }))).map((r) => [r.adId, r]));

      storage(true);
      let r = await byId();
      expect(r.ad_crK.thumbnailUrl).toBe('https://static.example.com/ad-creatives/c1/a.jpg');
      expect(r.ad_crK.format).toBe('IMAGE');
      expect(r.ad_crS.thumbnailUrl).toBe('https://cdn.meta/s.jpg');
      expect(r.ad_crN.thumbnailUrl).toBeNull();

      storage(false);
      r = await byId();
      expect(r.ad_crK.thumbnailUrl).toBe('https://cdn.meta/a.jpg');
    });
  });
});
