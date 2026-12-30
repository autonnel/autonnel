import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({ forExport: vi.fn() }));

vi.mock('@/composition/order-fulfillment-deps', () => ({
  makeOrderDashboardQuery: () => ({ forExport: state.forExport }),
}));

const exports = (...batches: unknown[][]) =>
  state.forExport.mockImplementation(async function* () {
    yield* batches;
  });

const facts = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('@/lib/dashboard/checkout-facts', () => ({ loadCheckoutFacts: facts.load }));

vi.mock('@/composition/make-tags', () => ({ makeTags: () => ({ defaultKey: async () => 'name' }) }));

import { GET } from '../export';
import { runWithContext } from '@/modules/identity/infra/als-tenant-context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';

const ctx = (qs = '') => ({ url: new URL(`http://admin.test/api/order/export${qs}`), locals: {} }) as never;

const asUser = (features: string[]) => ({
  kind: 'user' as const,
  userId: 'u1',
  tenantId: 'default',
  permissions: PermissionSet.of(features.map(toFeatureKey)),
});

const run = (qs = '', features = ['ORDERS']) =>
  runWithContext({ tenantId: 'default', principal: asUser(features) }, async () => GET(ctx(qs))) as Promise<Response>;

const order = (over: Record<string, unknown> = {}) => ({
  createdAt: '2026-07-31T10:00:00.000Z',
  orderNumber: '1001',
  status: 'PAID',
  customerName: null,
  customerEmail: 'buyer@example.com',
  capturedTotalMinor: 4999,
  currencyCode: 'USD',
  trackingNumber: null,
  storefrontHost: 'brand-a.com',
  ...over,
});

beforeEach(() => {
  facts.load.mockReset();
  facts.load.mockResolvedValue(new Map());
  state.forExport.mockReset();
  exports([order()]);
});

describe('GET /api/order/export: formula neutralization', () => {
  it('prefixes a buyer-planted formula so it is inert', async () => {
    exports([order({ customerName: "=cmd|'/C calc'!A0" })]);
    const csv = await (await run()).text();
    expect(csv).toContain(`"'=cmd`);
    expect(csv).not.toMatch(/,"=cmd/);
  });

  it('still requires the ORDERS feature', async () => {
    const res = await run('', []);
    expect(res.status).toBe(403);
  });
});

describe('GET /api/order/export: columns and filters', () => {
  it('exports tags of every key', async () => {
    exports([order({ tags: ['VIP'], attributes: { name: ['VIP'], Reason: ['late'] } })]);
    expect(await (await run()).text()).toContain('VIP, Reason: late');
  });

  it('has the storefront domain before the tags column, blank when unknown', async () => {
    exports([order(), order({ orderNumber: '1002', storefrontHost: null })]);
    const lines = (await (await run()).text()).replace(/^﻿/, '').split('\n');
    expect(lines[0]).toBe('Created At,Order #,Status,Customer,Amount,Currency,Tracking #,Domain,Tags,User ID,Products,Country,Error');
    expect(lines[1].endsWith(',"brand-a.com","","","","",""')).toBe(true);
    expect(lines[2].endsWith(',"","","","","",""')).toBe(true);
  });

  it('adds user, products, country and error, and survives a failed lookup', async () => {
    const row = order({ id: 'pi1', visitorId: 'my70', lines: [{ title: 'Pen - 3x', quantity: 2 }, { title: 'Cap', quantity: 1 }] });
    exports([row]);
    facts.load.mockResolvedValue(new Map([['pi1', { country: 'AU', error: { summary: 'INVALID_NUMBER', detail: 'x' } }]]));
    expect(await (await run()).text()).toContain('"my70","Pen - 3x x 2; Cap","AU","INVALID_NUMBER"');
    facts.load.mockRejectedValue(new Error('down'));
    expect(await (await run()).text()).toContain('"my70","Pen - 3x x 2; Cap","",""');
  });

  it('passes the list page filters through, including domain', async () => {
    await run('?format=csv&q=ann&status=PAID&status=SHIPPED&status=BOGUS&from=2026-01-01&to=2026-01-31&domain=Brand-A.com');
    expect(state.forExport).toHaveBeenCalledWith({
      search: 'ann',
      status: ['PAID', 'SHIPPED'],
      dateFrom: '2026-01-01',
      dateTo: '2026-01-31',
      domain: 'brand-a.com',
    });
  });

  it('exports everything when no filters are given', async () => {
    await run('?format=csv');
    expect(state.forExport).toHaveBeenCalledWith({});
  });
});

describe('GET /api/order/export: batches', () => {
  it('writes one header and every batch in order, with facts looked up per batch', async () => {
    exports([order({ id: 'a', orderNumber: '3' }), order({ id: 'b', orderNumber: '2' })], [order({ id: 'c', orderNumber: '1' })]);
    facts.load.mockImplementation(async (items: Array<{ id: string }>) => new Map(items.map((i) => [i.id, { country: `C-${i.id}`, error: null }])));
    const lines = (await (await run()).text()).split('\n');
    expect(lines).toHaveLength(4);
    expect(lines.slice(1).map((l) => l.split(',')[1])).toEqual(['"3"', '"2"', '"1"']);
    expect(lines.slice(1).map((l) => l.split(',').at(-2))).toEqual(['"C-a"', '"C-b"', '"C-c"']);
    expect(facts.load.mock.calls.map(([items]) => items.length)).toEqual([2, 1]);
  });

  it('is only the header when nothing matches', async () => {
    exports();
    const text = await (await run()).text();
    expect(text).toMatch(/^(\uFEFF)?Created At,[^\n]*,Error$/);
  });
});

describe('GET /api/order/export: tags', () => {
  it('adds a Tags column joined with commas and passes the tag filter through', async () => {
    exports([order({ tags: ['VIP', 'late'], attributes: { name: ['VIP', 'late'] } }), order({ orderNumber: '1002', tags: [] })]);
    const csv = await (await run('?tags=vip')).text();
    const [header, first, second] = csv.replace('\uFEFF', '').split('\n');
    expect(header.split(',')[8]).toBe('Tags');
    expect(first).toContain(',"VIP, late",');
    expect(second).toContain('"brand-a.com","",');
    expect(state.forExport.mock.calls[0][0]).toMatchObject({ tags: ['vip'] });
  });
});
