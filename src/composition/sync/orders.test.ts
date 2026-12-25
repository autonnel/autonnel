import { describe, it, expect, vi, beforeEach } from 'vitest';
import { orderSchema, pageSchema } from './contract-schemas.testkit';

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};
const lastWhere: Record<string, unknown> = {};

function cmp(a: unknown, b: unknown): number {
  const x = a instanceof Date ? a.getTime() : a;
  const y = b instanceof Date ? b.getTime() : b;
  return (x as number) < (y as number) ? -1 : (x as number) > (y as number) ? 1 : 0;
}

function matchValue(value: unknown, cond: unknown): boolean {
  if (cond === null || typeof cond !== 'object' || cond instanceof Date) return cmp(value, cond) === 0;
  return Object.entries(cond as Row).every(([op, arg]) => {
    switch (op) {
      case 'gt': return cmp(value, arg) > 0;
      case 'gte': return cmp(value, arg) >= 0;
      case 'lte': return cmp(value, arg) <= 0;
      case 'in': return (arg as unknown[]).some((a) => cmp(value, a) === 0);
      default: throw new Error(`fake prisma: unsupported operator ${op}`);
    }
  });
}

function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Row[]).some((w) => matches(row, w));
    if (key === 'AND') return (cond as Row[]).every((w) => matches(row, w));
    return matchValue(row[key], cond);
  });
}

function delegate(name: string) {
  return {
    findMany: async (args: { where?: Row; orderBy?: Row[]; take?: number; select?: Record<string, boolean> } = {}) => {
      lastWhere[name] = args.where;
      let out = (tables[name] ?? []).filter((r) => matches(r, args.where));
      out = [...out].sort((a, b) => {
        for (const o of args.orderBy ?? []) {
          const [k] = Object.keys(o);
          const d = cmp(a[k], b[k]);
          if (d !== 0) return d;
        }
        return 0;
      });
      if (args.take !== undefined) out = out.slice(0, args.take);
      return out.map((r) => (args.select ? Object.fromEntries(Object.keys(args.select).map((k) => [k, r[k] ?? null])) : { ...r }));
    },
  };
}

vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({
    order: delegate('order'),
    paymentIntent: delegate('paymentIntent'),
    transaction: delegate('transaction'),
    catalogVariantView: delegate('catalogVariantView'),
  }),
}));

import { readSyncOrders } from './orders';
import { InvalidSyncCursorError } from './cursor';

const NOW = new Date('2026-11-20T12:00:00.000Z');
const t = (iso: string) => new Date(iso);

function order(over: Row): Row {
  return {
    id: 'o-1',
    saleRef: 's-1',
    orderNumber: '1001',
    backendOrderNumber: null,
    status: 'PAID',
    capturedTotal: 10000,
    currencyCode: 'USD',
    paymentProvider: 'stripe',
    refunds: [],
    attribution: null,
    address: null,
    lines: [{ externalRef: 'gid://shopify/ProductVariant/v1', title: 'A', quantity: 1, unitPriceMinor: 10000, lineTotalMinor: 10000 }],
    createdAt: t('2026-11-15T10:00:00.000Z'),
    updatedAt: t('2026-11-15T10:00:00.000Z'),
    ...over,
  };
}

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k];
});

describe('readSyncOrders', () => {
  it('returns contract-shaped orders with paidAt, refunds, attribution, country and sku', async () => {
    tables.order = [
      order({
        id: 'o-1',
        saleRef: 's-1',
        backendOrderNumber: '1015',
        status: 'PARTIALLY_REFUNDED',
        refunds: [{ transactionId: 'rf-1', amountMinor: 3000 }],
        attribution: { firstSeenUrl: 'https://shop.test/lp?utm_source=facebook&campaign_id=c1&adset_id=as1&ad_id=ad1', visitorId: 'v1', funnelId: 'f1' },
        address: { line1: 'x', city: 'y', countryCode: 'us', postalCode: '1' },
        updatedAt: t('2026-11-18T08:00:00.000Z'),
      }),
    ];
    tables.paymentIntent = [{ saleRef: 's-1', capturedAt: t('2026-11-15T10:00:05.000Z') }];
    tables.transaction = [{ id: 'rf-1', createdAt: t('2026-11-18T07:59:00.000Z') }];
    tables.catalogVariantView = [{ externalVariantRef: 'gid://shopify/ProductVariant/v1', sku: 'SKU-A' }];

    const page = await readSyncOrders({ limit: 10, now: NOW });
    expect(pageSchema(orderSchema).safeParse(page).success).toBe(true);
    expect(page.items).toEqual([
      {
        id: 'o-1',
        saleRef: 's-1',
        orderNumber: '1001',
        backendOrderRef: '1015',
        status: 'PARTIALLY_REFUNDED',
        totalMinor: 10000,
        currency: 'USD',
        paymentProvider: 'stripe',
        paidAt: '2026-11-15T10:00:05.000Z',
        refunds: [{ amountMinor: 3000, at: '2026-11-18T07:59:00.000Z' }],
        attribution: { campaignId: 'c1', adsetId: 'as1', adId: 'ad1', platform: 'meta' },
        funnelId: 'f1',
        country: 'US',
        lines: [{ sku: 'SKU-A', quantity: 1 }],
        createdAt: '2026-11-15T10:00:00.000Z',
        updatedAt: '2026-11-18T08:00:00.000Z',
      },
    ]);
    expect(page.nextCursor).toEqual(expect.any(String));
  });

  it.each([
    ['SHIPPED', 'PAID'],
    ['DELIVERED', 'PAID'],
    ['REFUNDED', 'REFUNDED'],
  ])('maps %s to %s and keeps paidAt', async (status, expected) => {
    tables.order = [order({ status })];
    tables.paymentIntent = [{ saleRef: 's-1', capturedAt: t('2026-11-15T10:00:05.000Z') }];
    const [item] = (await readSyncOrders({ limit: 10, now: NOW })).items;
    expect(item.status).toBe(expected);
    expect(item.paidAt).toBe('2026-11-15T10:00:05.000Z');
  });

  it('falls back to the order creation time when the capture time is missing, and to updatedAt for an unknown refund time', async () => {
    tables.order = [order({ refunds: [{ transactionId: 'gone', amountMinor: 100 }], status: 'PARTIALLY_REFUNDED', updatedAt: t('2026-11-16T00:00:00.000Z') })];
    const [item] = (await readSyncOrders({ limit: 10, now: NOW })).items;
    expect(item.paidAt).toBe('2026-11-15T10:00:00.000Z');
    expect(item.refunds).toEqual([{ amountMinor: 100, at: '2026-11-16T00:00:00.000Z' }]);
  });

  it('sends paidAt null for an unpaid order', async () => {
    tables.order = [order({ status: 'PENDING' })];
    const [item] = (await readSyncOrders({ limit: 10, now: NOW })).items;
    expect(item.status).toBe('PENDING');
    expect(item.paidAt).toBeNull();
  });

  it('passes COD through as the payment provider with no capture time', async () => {
    tables.order = [order({ paymentProvider: 'COD', currencyCode: 'SAR', address: { countryCode: 'SA' } })];
    tables.paymentIntent = [{ saleRef: 's-1', capturedAt: t('2026-11-15T10:00:00.000Z') }];
    const [item] = (await readSyncOrders({ limit: 10, now: NOW })).items;
    expect(item.paymentProvider).toBe('COD');
    expect(item.status).toBe('PAID');
    expect(item.paidAt).toBeNull();
    expect(item.country).toBe('SA');
  });

  it('converts amounts to ISO minor units', async () => {
    tables.order = [
      order({ id: 'jp', saleRef: 'jp', currencyCode: 'jpy', capturedTotal: 100000, refunds: [{ transactionId: 'r', amountMinor: 50000 }], status: 'PARTIALLY_REFUNDED' }),
      order({ id: 'kw', saleRef: 'kw', currencyCode: 'KWD', capturedTotal: 1234, updatedAt: t('2026-11-15T10:00:01.000Z') }),
    ];
    const items = (await readSyncOrders({ limit: 10, now: NOW })).items;
    expect(items.map((i) => [i.currency, i.totalMinor, i.refunds.map((r) => r.amountMinor)])).toEqual([
      ['JPY', 1000, [500]],
      ['KWD', 12340, []],
    ]);
  });

  it('nulls invalid countries, unknown ad ids and an unset backend number', async () => {
    tables.order = [order({ address: { countryCode: 'USA' }, attribution: { firstSeenUrl: 'https://shop.test/?fbclid=x' } })];
    const [item] = (await readSyncOrders({ limit: 10, now: NOW })).items;
    expect(item.country).toBeNull();
    expect(item.attribution).toBeNull();
    expect(item.funnelId).toBeNull();
    expect(item.backendOrderRef).toBeNull();
    expect(item.lines).toEqual([{ sku: 'gid://shopify/ProductVariant/v1', quantity: 1 }]);
  });

  it('pages by (updatedAt, id), resumes after the cursor and replays the same page for the same cursor', async () => {
    const same = t('2026-11-15T10:00:00.000Z');
    tables.order = [
      order({ id: 'b', saleRef: 'b', updatedAt: same }),
      order({ id: 'a', saleRef: 'a', updatedAt: same }),
      order({ id: 'c', saleRef: 'c', updatedAt: t('2026-11-16T00:00:00.000Z') }),
    ];
    const p1 = await readSyncOrders({ limit: 2, now: NOW });
    expect(p1.items.map((i) => i.id)).toEqual(['a', 'b']);
    const p2 = await readSyncOrders({ cursor: p1.nextCursor!, limit: 2, now: NOW });
    expect(p2.items.map((i) => i.id)).toEqual(['c']);
    expect(p2.nextCursor).toEqual(expect.any(String));
    expect(await readSyncOrders({ cursor: p1.nextCursor!, limit: 2, now: NOW })).toEqual(p2);
    const p3 = await readSyncOrders({ cursor: p2.nextCursor!, limit: 2, now: NOW });
    expect(p3).toEqual({ items: [], nextCursor: null });
  });

  it('bounds a resumed page from below with an index-usable updatedAt >= cursor time', async () => {
    tables.order = [order({ id: 'a', saleRef: 'a' })];
    const { nextCursor } = await readSyncOrders({ limit: 1, now: NOW });
    await readSyncOrders({ cursor: nextCursor!, limit: 1, now: NOW });
    expect((lastWhere.order as { AND: unknown[] }).AND).toContainEqual({ updatedAt: { gte: t('2026-11-15T10:00:00.000Z') } });
  });

  it('excludes rows updated within the last 60 seconds', async () => {
    tables.order = [
      order({ id: 'settled', saleRef: 'x', updatedAt: t('2026-11-20T11:59:00.000Z') }),
      order({ id: 'fresh', saleRef: 'y', updatedAt: t('2026-11-20T11:59:00.001Z') }),
    ];
    expect((await readSyncOrders({ limit: 10, now: NOW })).items.map((i) => i.id)).toEqual(['settled']);
  });

  it('rejects a malformed cursor', async () => {
    await expect(readSyncOrders({ cursor: 'nope', limit: 10, now: NOW })).rejects.toBeInstanceOf(InvalidSyncCursorError);
  });
});
