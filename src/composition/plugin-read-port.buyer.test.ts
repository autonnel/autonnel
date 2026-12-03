import { describe, it, expect, vi, beforeEach } from 'vitest';

const queryRawUnsafe = vi.fn();
vi.mock('../lib/db', () => ({ getBasePrisma: () => ({ $queryRawUnsafe: queryRawUnsafe }) }));

import { runWithTenant } from '../lib/tenant/context';
import { readOrdersByBuyer, readPendingIntentsByBuyer, readPaymentMethods } from './plugin-read-port-buyer';

const since = '2026-11-01T00:00:00.000Z';
const asA = <T>(fn: () => Promise<T>) => runWithTenant('tA', fn);

beforeEach(() => queryRawUnsafe.mockReset());

type BuyerFn = (args: { email: string | null; visitorId: string | null; since: string }) => Promise<unknown[]>;
describe.each<[string, BuyerFn]>([
  ['orders', readOrdersByBuyer],
  ['intents', readPendingIntentsByBuyer],
])('%s: no identity', (_name, fn) => {
  it('skips the query when email and visitorId are both null', async () => {
    expect(await asA(() => fn({ email: null, visitorId: null, since }))).toEqual([]);
    expect(queryRawUnsafe).not.toHaveBeenCalled();
  });
  it('treats empty and deferred emails as null', async () => {
    expect(await asA(() => fn({ email: '', visitorId: null, since }))).toEqual([]);
    expect(await asA(() => fn({ email: 'Deferred@Express.invalid', visitorId: null, since }))).toEqual([]);
    expect(queryRawUnsafe).not.toHaveBeenCalled();
  });
});

describe('readOrdersByBuyer', () => {
  it('passes tenant, lowercased email, visitor and since, and maps rows', async () => {
    queryRawUnsafe.mockResolvedValue([{
      saleRef: 's1', status: 'PAID', capturedTotal: 1000, currencyCode: 'USD',
      createdAt: new Date('2026-11-05T00:00:00Z'), paymentProvider: 'STRIPE', host: 'a.test', funnelId: 'f1',
    }]);
    const rows = await asA(() => readOrdersByBuyer({ email: ' A@B.com ', visitorId: 'v1', since }));
    const [sql, ...params] = queryRawUnsafe.mock.calls[0];
    expect(params).toEqual(['tA', new Date(since), 'a@b.com', 'v1']);
    expect(sql).toContain('"customerEmail" = $3');
    expect(sql).toContain('jsonb_build_object(\'visitorId\', $4::text)');
    expect(sql).toContain('LIMIT 500');
    expect(rows).toEqual([{
      saleRef: 's1', status: 'PAID', capturedTotal: 1000, currencyCode: 'USD',
      createdAt: '2026-11-05T00:00:00.000Z', paymentProvider: 'STRIPE', host: 'a.test', funnelId: 'f1',
    }]);
  });

  it('uses only the visitor branch when email is null', async () => {
    queryRawUnsafe.mockResolvedValue([]);
    await asA(() => readOrdersByBuyer({ email: null, visitorId: 'v1', since }));
    const [sql, ...params] = queryRawUnsafe.mock.calls[0];
    expect(params).toEqual(['tA', new Date(since), 'v1']);
    expect(sql).not.toContain('customerEmail');
  });

  it('uses only the email branch when visitorId is null', async () => {
    queryRawUnsafe.mockResolvedValue([]);
    await asA(() => readOrdersByBuyer({ email: 'a@b.com', visitorId: null, since }));
    const [sql, ...params] = queryRawUnsafe.mock.calls[0];
    expect(params).toEqual(['tA', new Date(since), 'a@b.com']);
    expect(sql).not.toContain('visitorId');
  });
});

describe('readPendingIntentsByBuyer', () => {
  it('filters PROCESSING and AUTHORIZED without an order and maps rows', async () => {
    queryRawUnsafe.mockResolvedValue([{
      saleRef: 's2', provider: 'PAYPAL', amountMinor: 500, currencyCode: 'EUR',
      createdAt: new Date('2026-11-06T00:00:00Z'), host: 'b.test', funnelId: null,
    }]);
    const rows = await asA(() => readPendingIntentsByBuyer({ email: 'A@b.com', visitorId: 'v2', since }));
    const [sql, ...params] = queryRawUnsafe.mock.calls[0];
    expect(params).toEqual(['tA', new Date(since), 'a@b.com', 'v2']);
    expect(sql).toContain("status IN ('PROCESSING', 'AUTHORIZED')");
    expect(sql).toContain('NOT EXISTS');
    expect(sql).toContain("'buyer'->>'channel' = 'email'");
    expect(sql).toContain('LIMIT 100');
    expect(rows).toEqual([{
      saleRef: 's2', provider: 'PAYPAL', amountMinor: 500, currencyCode: 'EUR',
      createdAt: '2026-11-06T00:00:00.000Z', host: 'b.test', funnelId: null,
    }]);
  });
});

describe('readPaymentMethods', () => {
  it('lists registered providers by db key and display name', () => {
    const methods = readPaymentMethods();
    expect(methods.length).toBeGreaterThan(0);
    for (const m of methods) {
      expect(typeof m.provider).toBe('string');
      expect(typeof m.displayName).toBe('string');
    }
    expect(methods.map((m) => m.provider)).toContain('STRIPE');
  });
});
