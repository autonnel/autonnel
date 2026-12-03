import { describe, it, expect, vi, beforeEach } from 'vitest';

interface Row { tenantId: string; date: Date; base: string; quote: string; rate: number; source: string }

const h = vi.hoisted(() => ({
  rows: [] as Row[],
  config: undefined as unknown,
}));

vi.mock('@/lib/config/get-config', () => ({
  getConfig: async () => h.config,
  setConfig: async (_k: string, v: unknown) => { h.config = v; },
}));
vi.mock('@/lib/tenant/context', () => ({ getCurrentTenantId: () => 'default' }));
vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({
    exchangeRate: {
      findFirst: async ({ where, orderBy }: { where: { base: string; quote: string; date: { lte: Date } }; orderBy: { date: 'desc' } }) => {
        void orderBy;
        const hits = h.rows
          .filter((r) => r.base === where.base && r.quote === where.quote && r.date <= where.date.lte)
          .sort((a, b) => b.date.getTime() - a.date.getTime());
        return hits[0] ?? null;
      },
      count: async () => h.rows.length,
      createMany: async ({ data }: { data: Omit<Row, 'tenantId'>[]; skipDuplicates?: boolean }) => {
        let count = 0;
        for (const d of data) {
          if (h.rows.some((r) => r.date.getTime() === d.date.getTime() && r.base === d.base && r.quote === d.quote)) continue;
          h.rows.push({ tenantId: 'default', ...d });
          count++;
        }
        return { count };
      },
    },
  }),
}));

import type { EcbDaily } from './fetch-ecb';
import { rateOn, convertMinor, refreshAutoRates } from './rates';

const day = (s: string) => new Date(`${s}T00:00:00.000Z`);
const row = (date: string, quote: string, rate: number): Row => ({ tenantId: 'default', date: day(date), base: 'EUR', quote, rate, source: 'ecb' });

beforeEach(() => {
  h.rows = [];
  h.config = undefined;
});

describe('rateOn', () => {
  it('same currency returns 1', async () => {
    expect(await rateOn('2026-11-16', 'USD', 'USD')).toBe(1);
  });

  it('cross rate through EUR base', async () => {
    h.rows = [row('2026-11-16', 'USD', 1.1), row('2026-11-16', 'GBP', 0.85)];
    expect(await rateOn('2026-11-16', 'GBP', 'USD')).toBeCloseTo(1.2941, 4);
    expect(await rateOn('2026-11-16', 'EUR', 'USD')).toBeCloseTo(1.1, 6);
    expect(await rateOn('2026-11-16', 'USD', 'EUR')).toBeCloseTo(1 / 1.1, 6);
  });

  it('falls back to latest earlier rate', async () => {
    h.rows = [row('2026-11-13', 'USD', 1.05), row('2026-11-14', 'USD', 1.1)];
    expect(await rateOn('2026-11-16', 'EUR', 'USD')).toBe(1.1);
  });

  it('returns null for an invalid date string', async () => {
    h.rows = [row('2026-11-16', 'USD', 1.1)];
    expect(await rateOn('nope', 'EUR', 'USD')).toBeNull();
    expect(await rateOn('2026-13-45', 'EUR', 'USD')).toBeNull();
    expect(await convertMinor(100, 'EUR', 'USD', 'nope')).toBeNull();
  });

  it('returns null when no rate exists on or before date', async () => {
    h.rows = [row('2026-11-17', 'USD', 1.1)];
    expect(await rateOn('2026-11-16', 'EUR', 'USD')).toBeNull();
    expect(await rateOn('2026-11-16', 'JPY', 'USD')).toBeNull();
  });

  it('manual mode uses manualRates (units of reporting currency per 1 unit) and ignores stored rows', async () => {
    h.rows = [row('2026-11-16', 'USD', 1.5), row('2026-11-16', 'GBP', 0.5)];
    h.config = { reportingCurrency: 'USD', mode: 'manual', manualRates: { EUR: 1.08, GBP: 1.25 } };
    expect(await rateOn('2026-11-16', 'EUR', 'USD')).toBe(1.08);
    expect(await rateOn('2026-11-16', 'USD', 'EUR')).toBeCloseTo(1 / 1.08, 9);
    expect(await rateOn('2026-11-16', 'EUR', 'GBP')).toBeCloseTo(1.08 / 1.25, 9);
    expect(await rateOn('2026-11-16', 'JPY', 'USD')).toBeNull();
  });
});

describe('convertMinor', () => {
  it('rounds half away from zero', async () => {
    h.config = { reportingCurrency: 'USD', mode: 'manual', manualRates: { EUR: 0.5 } };
    expect(await convertMinor(5, 'EUR', 'USD', '2026-11-16')).toBe(3);
    expect(await convertMinor(-5, 'EUR', 'USD', '2026-11-16')).toBe(-3);
    expect(await convertMinor(4, 'EUR', 'USD', '2026-11-16')).toBe(2);
  });

  it('returns null without a rate', async () => {
    expect(await convertMinor(100, 'EUR', 'USD', '2026-11-16')).toBeNull();
  });
});

describe('refreshAutoRates', () => {
  it('writes ECB rows once per date, idempotently', async () => {
    const fetcher = async () => ({ date: '2026-11-16', base: 'EUR' as const, rates: { USD: 1.1, GBP: 0.85 } });
    const range = vi.fn(async () => []);
    expect(await refreshAutoRates(fetcher, range)).toEqual({ written: 2 });
    expect(h.rows).toHaveLength(2);
    expect(h.rows[0]).toMatchObject({ base: 'EUR', source: 'ecb', date: day('2026-11-16') });
    expect(await refreshAutoRates(fetcher, range)).toEqual({ written: 0 });
    expect(h.rows).toHaveLength(2);
    expect(range).toHaveBeenCalledTimes(1);
  });

  it('backfills 400 days of history when the table is empty, not otherwise', async () => {
    const latest = async () => ({ date: '2026-11-16', base: 'EUR' as const, rates: { USD: 1.1 } });
    const range = vi.fn(async (_from: string, _to: string): Promise<EcbDaily[]> => [
      { date: '2025-10-13', base: 'EUR' as const, rates: { USD: 1.05, GBP: 0.84 } },
      { date: '2025-10-14', base: 'EUR' as const, rates: { USD: 1.06 } },
    ]);
    expect(await refreshAutoRates(latest, range)).toEqual({ written: 4 });
    const [from, to] = range.mock.calls[0] as unknown as [string, string];
    expect((Date.parse(to) - Date.parse(from)) / 86_400_000).toBe(400);
    expect(await rateOn('2025-10-13', 'EUR', 'GBP')).toBe(0.84);
    range.mockClear();
    await refreshAutoRates(latest, range);
    expect(range).not.toHaveBeenCalled();
  });

  it('range fetch failure writes nothing', async () => {
    const latest = async () => ({ date: '2026-11-16', base: 'EUR' as const, rates: { USD: 1.1 } });
    await expect(refreshAutoRates(latest, async () => { throw new Error('range down'); })).rejects.toThrow('range down');
    expect(h.rows).toHaveLength(0);
  });

  it('skips non-positive rates', async () => {
    const fetcher = async () => ({ date: '2026-11-16', base: 'EUR' as const, rates: { USD: 1.1, XXX: 0, YYY: Number.NaN } });
    expect(await refreshAutoRates(fetcher, async () => [])).toEqual({ written: 1 });
  });

  it('fetch failure writes nothing', async () => {
    const fetcher = async () => { throw new Error('boom'); };
    await expect(refreshAutoRates(fetcher, async () => [])).rejects.toThrow('boom');
    expect(h.rows).toHaveLength(0);
  });
});
