import { describe, it, expect, vi, beforeEach } from 'vitest';
import { adObjectSchema, adSpendSchema, pageSchema } from './contract-schemas.testkit';

const raw = vi.hoisted(() => ({ calls: [] as Array<{ sql: string; params: unknown[] }>, rows: [] as unknown[] }));

vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({
    $queryRawUnsafe: async (sql: string, ...params: unknown[]) => {
      raw.calls.push({ sql, params });
      return raw.rows;
    },
  }),
}));
vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 'tenant-1' }));

import { readSyncAdSpend } from './ad-spend';
import { readSyncAdObjects } from './ad-objects';
import { decodeCursor, encodeCursor, InvalidSyncCursorError } from './cursor';

const NOW = new Date('2026-11-20T12:00:00.000Z');
const WATERMARK = new Date('2026-11-20T11:59:00.000Z');

beforeEach(() => {
  raw.calls = [];
  raw.rows = [];
});

function spendRow(over: Record<string, unknown> = {}) {
  return {
    platform: 'META',
    accountId: 'act-1',
    accountTimezone: 'America/Los_Angeles',
    adId: 'ad-1',
    adsetId: 'as-1',
    campaignId: 'c-1',
    date: '2026-11-18',
    currency: 'usd',
    spendMinor: 2500,
    impressions: 1000,
    clicks: 40,
    syncedAt: new Date('2026-11-19T03:00:00.000Z'),
    ...over,
  };
}

describe('readSyncAdSpend', () => {
  it('maps metric rows to the contract and resumes from the last row', async () => {
    raw.rows = [spendRow(), spendRow({ date: '2026-11-19', adsetId: null, campaignId: null, accountTimezone: null, currency: 'JPY', spendMinor: 123456, impressions: 7n, clicks: '3' })];
    const page = await readSyncAdSpend({ limit: 2, now: NOW });
    expect(pageSchema(adSpendSchema).safeParse(page).success).toBe(true);
    expect(page.items).toEqual([
      { platform: 'meta', accountId: 'act-1', accountTimezone: 'America/Los_Angeles', adId: 'ad-1', adsetId: 'as-1', campaignId: 'c-1', date: '2026-11-18', currency: 'USD', spendMinor: 2500, impressions: 1000, clicks: 40, syncedAt: '2026-11-19T03:00:00.000Z' },
      { platform: 'meta', accountId: 'act-1', accountTimezone: 'UTC', adId: 'ad-1', adsetId: '', campaignId: '', date: '2026-11-19', currency: 'JPY', spendMinor: 1235, impressions: 7, clicks: 3, syncedAt: '2026-11-19T03:00:00.000Z' },
    ]);
    expect(decodeCursor('ad-spend', page.nextCursor!)).toEqual(['2026-11-19T03:00:00.000Z', 'META', 'act-1', 'ad-1', '2026-11-19']);
  });

  it('applies the tenant, the 60s watermark and the limit on a first page', async () => {
    await readSyncAdSpend({ limit: 50, now: NOW });
    const [{ sql, params }] = raw.calls;
    expect(params).toEqual(['tenant-1', WATERMARK, 50]);
    expect(sql).toMatch(/m\."syncedAt" <= \$2/);
    expect(sql).toMatch(/ORDER BY m\."syncedAt", c\."platform", c\."externalAccountId", cr\."externalAdId", m\."date"/);
    expect(sql).not.toMatch(/\$4/);
  });

  it('seeks past the cursor tuple, so the same cursor always asks for the same page', async () => {
    const cursor = encodeCursor('ad-spend', ['2026-11-19T03:00:00.000Z', 'META', 'act-1', 'ad-1', '2026-11-18']);
    await readSyncAdSpend({ cursor, limit: 10, now: NOW });
    await readSyncAdSpend({ cursor, limit: 10, now: NOW });
    expect(raw.calls[0]).toEqual(raw.calls[1]);
    const { sql, params } = raw.calls[0];
    expect(params).toEqual(['tenant-1', WATERMARK, new Date('2026-11-19T03:00:00.000Z'), 'META', 'act-1', 'ad-1', '2026-11-18', 10]);
    expect(sql).toMatch(/\(m\."syncedAt", c\."platform", c\."externalAccountId", cr\."externalAdId", m\."date"\) > \(\$3, \$4, \$5, \$6, \$7::date\)/);
  });

  it('returns a null cursor on an empty page', async () => {
    expect(await readSyncAdSpend({ limit: 10, now: NOW })).toEqual({ items: [], nextCursor: null });
  });

  it('rejects a cursor from another stream before querying', async () => {
    const cursor = encodeCursor('orders', ['2026-11-19T03:00:00.000Z', 'o-1']);
    await expect(readSyncAdSpend({ cursor, limit: 10, now: NOW })).rejects.toBeInstanceOf(InvalidSyncCursorError);
    expect(raw.calls).toHaveLength(0);
  });
});

describe('readSyncAdObjects', () => {
  const objectRow = (over: Record<string, unknown> = {}) => ({
    platform: 'META', accountId: 'act-1', level: 'campaign', id: 'c-1', parentId: null, name: 'Campaign 1',
    updatedAt: new Date('2026-11-18T00:00:00.000Z'), ...over,
  });

  it('maps campaign, adset and ad rows with their parents', async () => {
    raw.rows = [
      objectRow(),
      objectRow({ level: 'adset', id: 'as-1', parentId: 'c-1', name: 'Adset 1' }),
      objectRow({ level: 'ad', id: 'ad-1', parentId: 'as-1', name: null }),
    ];
    const page = await readSyncAdObjects({ limit: 3, now: NOW });
    expect(pageSchema(adObjectSchema).safeParse(page).success).toBe(true);
    expect(page.items).toEqual([
      { platform: 'meta', accountId: 'act-1', level: 'campaign', id: 'c-1', parentId: null, name: 'Campaign 1', updatedAt: '2026-11-18T00:00:00.000Z' },
      { platform: 'meta', accountId: 'act-1', level: 'adset', id: 'as-1', parentId: 'c-1', name: 'Adset 1', updatedAt: '2026-11-18T00:00:00.000Z' },
      { platform: 'meta', accountId: 'act-1', level: 'ad', id: 'ad-1', parentId: 'as-1', name: '', updatedAt: '2026-11-18T00:00:00.000Z' },
    ]);
    expect(decodeCursor('ad-objects', page.nextCursor!)).toEqual(['2026-11-18T00:00:00.000Z', 'ad-1', 'META', 'ad']);
  });

  it('derives all three levels from creatives, behind the watermark, ordered by (updatedAt, id)', async () => {
    await readSyncAdObjects({ limit: 20, now: NOW });
    const [{ sql, params }] = raw.calls;
    expect(params).toEqual(['tenant-1', WATERMARK, 20]);
    for (const level of ['campaign', 'adset', 'ad']) expect(sql).toContain(`'${level}'`);
    expect(sql).toMatch(/cr\."updatedAt" <= \$2/);
    expect(sql).toMatch(/ORDER BY "updatedAt", "id", "platform", "level"/);
  });

  it('seeks past the cursor tuple', async () => {
    const cursor = encodeCursor('ad-objects', ['2026-11-18T00:00:00.000Z', 'ad-1', 'META', 'ad']);
    await readSyncAdObjects({ cursor, limit: 5, now: NOW });
    const [{ sql, params }] = raw.calls;
    expect(params).toEqual(['tenant-1', WATERMARK, new Date('2026-11-18T00:00:00.000Z'), 'ad-1', 'META', 'ad', 5]);
    expect(sql).toMatch(/\("updatedAt", "id", "platform", "level"\) > \(\$3, \$4, \$5, \$6\)/);
    expect(sql).toMatch(/cr\."updatedAt" >= \$3/);
  });

  it('returns a null cursor on an empty page and rejects a malformed cursor', async () => {
    expect(await readSyncAdObjects({ limit: 10, now: NOW })).toEqual({ items: [], nextCursor: null });
    await expect(readSyncAdObjects({ cursor: '%%%', limit: 10, now: NOW })).rejects.toBeInstanceOf(InvalidSyncCursorError);
  });
});
