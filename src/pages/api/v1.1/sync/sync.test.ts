import { describe, it, expect, vi, beforeEach } from 'vitest';
import { adObjectSchema, adSpendSchema, orderSchema, pageSchema, tagValueSchema } from '@/composition/sync/contract-schemas.testkit';
vi.mock("@/lib/agent-access/config", async (orig) => ({
  ...(await orig<typeof import("@/lib/agent-access/config")>()),
  getAgentAccess: async () => ({ mcpEnabled: true, restEnabled: true, instructions: "", toolNotes: {} }),
}));


const state = vi.hoisted(() => ({
  scope: ['ORDERS', 'ANALYTICS'] as string[],
  orders: [] as Record<string, unknown>[],
  tagKey: null as { id: string; multi: boolean } | null,
  rawRows: [] as unknown[],
  rawCalls: 0,
}));

vi.mock('@/composition/identity-deps', () => ({ resolveIdentityDeps: () => ({}) }));
vi.mock('@/composition/make-identity', () => ({
  makeIdentity: () => ({
    apiAuth: {
      authenticate: async (header: string | null) => {
        if (header !== 'Bearer sk_good') return null;
        const { PermissionSet } = await import('@/modules/identity/domain/permission-set');
        const { toFeatureKey } = await import('@/modules/identity/domain/feature-key');
        return {
          kind: 'apiClient',
          apiKeyId: 'k1',
          tenantId: 'default',
          // Read-only: the sync routes must not require writeAccess.
          writeAccess: false,
          permissions: PermissionSet.of(state.scope.map(toFeatureKey)),
        };
      },
    },
  }),
}));
vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({
    order: { findMany: async (args: { take: number }) => state.orders.slice(0, args.take) },
    paymentIntent: { findMany: async () => [] },
    transaction: { findMany: async () => [] },
    catalogVariantView: { findMany: async () => [] },
    tagKey: { findFirst: async () => state.tagKey },
  }),
}));
vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({
    $queryRawUnsafe: async () => {
      state.rawCalls += 1;
      return state.rawRows;
    },
  }),
}));

import { GET as OrdersGet } from './orders';
import { GET as AdSpendGet } from './ad-spend';
import { GET as AdObjectsGet } from './ad-objects';
import { GET as TagValuesGet } from './tag-values';

function ctx(path: string, key: string | null = 'sk_good') {
  const url = new URL(`http://test${path}`);
  const headers: Record<string, string> = key ? { authorization: `Bearer ${key}` } : {};
  return { request: new Request(url, { headers }), locals: {}, params: {}, url } as never;
}

async function call(route: unknown, path: string, key?: string | null) {
  const res = (await (route as (c: unknown) => Promise<Response>)(ctx(path, key))) as Response;
  return { status: res.status, body: (await res.json()) as any };
}

beforeEach(() => {
  state.scope = ['ORDERS', 'ANALYTICS'];
  state.orders = [];
  state.tagKey = null;
  state.rawRows = [];
  state.rawCalls = 0;
});

describe('GET /api/v1.1/sync/*', () => {
  it('serves an orders page matching the contract', async () => {
    state.orders = [{
      id: 'o-1', saleRef: 's-1', orderNumber: '1001', backendOrderNumber: null, status: 'DELIVERED', capturedTotal: 500,
      currencyCode: 'USD', paymentProvider: 'COD', refunds: [], attribution: null, address: { countryCode: 'SA' },
      lines: [], createdAt: new Date('2026-11-15T10:00:00.000Z'), updatedAt: new Date('2026-11-15T10:00:00.000Z'),
    }];
    const { status, body } = await call(OrdersGet, '/api/v1.1/sync/orders?limit=500');
    expect(status).toBe(200);
    expect(pageSchema(orderSchema).safeParse(body).success).toBe(true);
    expect(body.items[0]).toMatchObject({ status: 'PAID', paymentProvider: 'COD', paidAt: null, country: 'SA' });
  });

  it('serves ad spend and ad object pages matching the contract', async () => {
    state.rawRows = [{
      syncedAt: new Date('2026-11-19T03:00:00.000Z'), platform: 'META', accountId: 'act-1', accountTimezone: 'UTC', adId: 'ad-1',
      adsetId: 'as-1', campaignId: 'c-1', date: '2026-11-18', currency: 'USD', spendMinor: 1, impressions: 1, clicks: 1,
    }];
    const spend = await call(AdSpendGet, '/api/v1.1/sync/ad-spend');
    expect(spend.status).toBe(200);
    expect(pageSchema(adSpendSchema).safeParse(spend.body).success).toBe(true);

    state.rawRows = [{ updatedAt: new Date('2026-11-18T00:00:00.000Z'), id: 'c-1', platform: 'META', level: 'campaign', accountId: 'act-1', parentId: null, name: 'C' }];
    const objects = await call(AdObjectsGet, '/api/v1.1/sync/ad-objects');
    expect(objects.status).toBe(200);
    expect(pageSchema(adObjectSchema).safeParse(objects.body).success).toBe(true);
  });

  it('serves tag values, and 400 on an unknown key or a missing one', async () => {
    state.tagKey = { id: 'k1', multi: false };
    state.rawRows = [{ kind: 'campaign', id: 'c-1', value: 'A', conflict: false }];
    const ok = await call(TagValuesGet, '/api/v1.1/sync/tag-values?key=project&limit=500');
    expect(ok.status).toBe(200);
    expect(pageSchema(tagValueSchema).safeParse(ok.body).success).toBe(true);
    expect((await call(TagValuesGet, '/api/v1.1/sync/tag-values')).status).toBe(400);
    expect((await call(TagValuesGet, '/api/v1.1/sync/tag-values?key=project&cursor=bm9wZQ')).status).toBe(400);
    state.tagKey = null;
    const unknown = await call(TagValuesGet, '/api/v1.1/sync/tag-values?key=nope');
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toMatch(/Unknown single-value tag key/);
    state.scope = ['ORDERS'];
    expect((await call(TagValuesGet, '/api/v1.1/sync/tag-values?key=project')).status).toBe(403);
  });

  it('returns { items: [], nextCursor: null } on an empty page', async () => {
    expect((await call(OrdersGet, '/api/v1.1/sync/orders')).body).toEqual({ items: [], nextCursor: null });
    expect((await call(AdSpendGet, '/api/v1.1/sync/ad-spend')).body).toEqual({ items: [], nextCursor: null });
  });

  it.each([
    ['orders', OrdersGet],
    ['ad-spend', AdSpendGet],
    ['ad-objects', AdObjectsGet],
  ])('%s: 400 on an unknown or malformed cursor', async (name, route) => {
    const res = await call(route, `/api/v1.1/sync/${name}?cursor=bm9wZQ`);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/cursor/i);
    expect(state.rawCalls).toBe(0);
  });

  it('400 on a cursor from another stream', async () => {
    state.orders = [{
      id: 'o-1', saleRef: 's-1', orderNumber: '1', backendOrderNumber: null, status: 'PAID', capturedTotal: 1, currencyCode: 'USD',
      paymentProvider: null, refunds: [], attribution: null, address: null, lines: [],
      createdAt: new Date('2026-11-15T10:00:00.000Z'), updatedAt: new Date('2026-11-15T10:00:00.000Z'),
    }];
    const { body } = await call(OrdersGet, '/api/v1.1/sync/orders');
    const res = await call(AdSpendGet, `/api/v1.1/sync/ad-spend?cursor=${body.nextCursor}`);
    expect(res.status).toBe(400);
  });

  it.each(['0', '501', '1.5', 'x'])('400 on limit=%s', async (limit) => {
    expect((await call(OrdersGet, `/api/v1.1/sync/orders?limit=${limit}`)).status).toBe(400);
  });

  it('401 on a bad or missing key', async () => {
    expect((await call(OrdersGet, '/api/v1.1/sync/orders', 'sk_bad')).status).toBe(401);
    expect((await call(AdSpendGet, '/api/v1.1/sync/ad-spend', null)).status).toBe(401);
    expect((await call(AdObjectsGet, '/api/v1.1/sync/ad-objects', null)).status).toBe(401);
  });

  it('403 without the feature grant', async () => {
    state.scope = ['ANALYTICS'];
    expect((await call(OrdersGet, '/api/v1.1/sync/orders')).status).toBe(403);
    state.scope = ['ORDERS'];
    expect((await call(AdSpendGet, '/api/v1.1/sync/ad-spend')).status).toBe(403);
    expect((await call(AdObjectsGet, '/api/v1.1/sync/ad-objects')).status).toBe(403);
  });
});
