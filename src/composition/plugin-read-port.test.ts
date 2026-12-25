import { describe, it, expect, vi, beforeEach } from 'vitest';

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};
let llmModels: unknown[] = [];

function cmp(a: unknown, b: unknown): number {
  const x = a instanceof Date ? a.getTime() : a;
  const y = b instanceof Date ? b.getTime() : b;
  return (x as number) < (y as number) ? -1 : (x as number) > (y as number) ? 1 : 0;
}

function matchValue(value: unknown, cond: unknown): boolean {
  if (cond === null || typeof cond !== 'object' || cond instanceof Date) {
    return cond === null ? value === null || value === undefined : cmp(value, cond) === 0;
  }
  const c = cond as Record<string, unknown>;
  if ('path' in c) {
    let v: unknown = value;
    for (const k of c.path as string[]) v = v && typeof v === 'object' ? (v as Row)[k] : undefined;
    return v === c.equals;
  }
  return Object.entries(c).every(([op, arg]) => {
    switch (op) {
      case 'gt': return cmp(value, arg) > 0;
      case 'gte': return cmp(value, arg) >= 0;
      case 'lt': return cmp(value, arg) < 0;
      case 'lte': return cmp(value, arg) <= 0;
      case 'in': return (arg as unknown[]).some((a) => cmp(value, a) === 0);
      case 'not': return !matchValue(value, arg);
      case 'equals': return cmp(value, arg) === 0;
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

function project(row: Row, select?: Record<string, boolean>): Row {
  if (!select) return { ...row };
  return Object.fromEntries(Object.keys(select).map((k) => [k, row[k] ?? null]));
}

function delegate(name: string) {
  const rows = () => (tables[name] ??= []);
  const findMany = async (args: { where?: Row; orderBy?: Row | Row[]; take?: number; select?: Record<string, boolean> } = {}) => {
    let out = rows().filter((r) => matches(r, args.where));
    const orders = args.orderBy ? (Array.isArray(args.orderBy) ? args.orderBy : [args.orderBy]) : [];
    out = [...out].sort((a, b) => {
      for (const o of orders) {
        const [k, dir] = Object.entries(o)[0];
        const d = cmp(a[k], b[k]);
        if (d !== 0) return dir === 'desc' ? -d : d;
      }
      return 0;
    });
    if (args.take !== undefined) out = out.slice(0, args.take);
    return out.map((r) => project(r, args.select));
  };
  return {
    findMany,
    findFirst: async (args: Parameters<typeof findMany>[0] = {}) => (await findMany({ ...args, take: 1 }))[0] ?? null,
    count: async (args: { where?: Row } = {}) => rows().filter((r) => matches(r, args.where)).length,
  };
}

vi.mock('../modules/platform/infra/prisma-tenant-extension', async (importOriginal) => {
  const real = await importOriginal<typeof import('../modules/platform/infra/prisma-tenant-extension')>();
  const inject = real.buildTenantInjector(new Set());
  const models: Record<string, string> = {
    userActivityEvent: 'UserActivityEvent', order: 'Order', paymentIntent: 'PaymentIntent',
    adDailyMetric: 'AdDailyMetric', adCreative: 'AdCreative', adAccountConnection: 'AdAccountConnection', adSyncRun: 'AdSyncRun',
    funnel: 'Funnel', catalogProductView: 'CatalogProductView', catalogVariantView: 'CatalogVariantView',
    pageEngagement: 'PageEngagement', page: 'Page',
    externalConversion: 'ExternalConversion', postback: 'Postback', adAttributionTouch: 'AdAttributionTouch',
  };
  const client = Object.fromEntries(
    Object.entries(models).map(([key, model]) => {
      const d = delegate(key) as unknown as Record<string, (a: unknown) => Promise<unknown>>;
      const wrapped = Object.fromEntries(
        Object.entries(d).map(([op, fn]) => [op, (args: unknown) => inject({ model, operation: op, args: args ?? {}, query: fn })]),
      );
      return [key, wrapped];
    }),
  );
  return { ...real, getTenantPrisma: () => client };
});

vi.mock('../lib/config/get-config', () => ({
  getConfig: vi.fn(async (key: string) => (key === 'llm.models' ? llmModels : undefined)),
  setConfig: vi.fn(),
}));

const heldTags = new Map<string, Record<string, string[]>>();
const funnelKeys = [{ id: 'k0', name: 'name', multi: true, requiredOn: [], isDefault: true, appliesTo: ['funnel'] }];
vi.mock('./make-tags', () => ({
  makeTags: () => ({
    keys: async () => funnelKeys,
    attributesOf: async (_entity: string, ids: string[]) => new Map(ids.map((id) => [id, heldTags.get(id) ?? {}])),
  }),
}));

import { runWithTenant } from '../lib/tenant/context';
import { LlmNotConfiguredError } from '../lib/llm/errors';
import { makePluginLlmPort, makePluginReadPort, READ_SETTLE_LAG_MS } from './plugin-read-port';

const read = makePluginReadPort();
const asA = <T>(fn: () => Promise<T>) => runWithTenant('tA', fn);

function event(id: string, over: Row = {}): Row {
  return {
    id, tenantId: 'tA', visitorId: 'v1', sessionId: 's1', funnelId: 'f1', pageId: 'p1', stepId: null,
    kind: 'page_view', url: 'https://x.test/a', referrer: null, metadata: { big: 'x' },
    occurredAt: new Date('2026-11-01T00:00:00Z'), createdAt: new Date('2026-11-01T00:00:00Z'), ...over,
  };
}

function order(id: string, saleRef: string, over: Row = {}): Row {
  return {
    id, tenantId: 'tA', saleRef, status: 'PAID', capturedTotal: 1000, currencyCode: 'USD',
    lines: [{ sku: 'a' }], refunds: [], attribution: null, customerEmail: 'b@x.test',
    createdAt: new Date('2026-11-01T00:00:00Z'), updatedAt: new Date('2026-11-02T00:00:00Z'), ...over,
  };
}

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k];
  llmModels = [];
  heldTags.clear();
});

describe('activityEvents', () => {
  it('pages through equal createdAt by id', async () => {
    tables.userActivityEvent = ['e3', 'e1', 'e5', 'e2', 'e4'].map((id) => event(id));
    const seen: string[] = [];
    let after: { at: string; id: string } | undefined;
    for (let i = 0; i < 3; i++) {
      const page = await asA(() => read.activityEvents({ after, limit: 2 }));
      seen.push(...page.rows.map((r) => r.id));
      after = page.next ?? undefined;
      if (i < 2) expect(page.next).not.toBeNull();
      else expect(page.next).toBeNull();
    }
    expect(seen).toEqual(['e1', 'e2', 'e3', 'e4', 'e5']);
  });

  it('filters by kind, projects without metadata and returns the stored country and asn', async () => {
    tables.userActivityEvent = [event('e1'), event('e2', { kind: 'payment_error', country: 'DE', asn: 32934 })];
    const page = await asA(() => read.activityEvents({ limit: 10, kinds: ['payment_error'] }));
    expect(page.rows).toEqual([{
      id: 'e2', visitorId: 'v1', sessionId: 's1', funnelId: 'f1', pageId: 'p1', stepId: null,
      kind: 'payment_error', url: 'https://x.test/a', country: 'DE', asn: 32934,
      paymentMethod: null, buyerPicked: false,
      occurredAt: '2026-11-01T00:00:00.000Z', createdAt: '2026-11-01T00:00:00.000Z',
    }]);
    expect(page.next).toBeNull();
  });

  it('derives the payment method and buyer pick without exposing metadata', async () => {
    tables.userActivityEvent = [
      event('e1', { kind: 'payment_button_click', metadata: { provider: 'paypal', flow: 'express' } }),
      event('e2', { kind: 'payment_button_click', metadata: { provider: 'stripe' } }),
      event('e3', { kind: 'add_to_cart', metadata: { items: { userInitiated: true, products: [] } } }),
      event('e4', { kind: 'add_to_cart', metadata: { items: { userInitiated: false } } }),
      event('e5', { kind: 'page_view', metadata: { provider: 'paypal' } }),
    ];
    const page = await asA(() => read.activityEvents({ limit: 10 }));
    expect(page.rows.map((r) => [r.id, r.paymentMethod, r.buyerPicked])).toEqual([
      ['e1', 'paypal_express', false],
      ['e2', 'stripe', false],
      ['e3', null, true],
      ['e4', null, false],
      ['e5', null, false],
    ]);
    expect(page.rows.every((r) => !('metadata' in r))).toBe(true);
  });

  it('caps the limit at 5000', async () => {
    tables.userActivityEvent = Array.from({ length: 5003 }, (_, i) => event(`e${String(i).padStart(5, '0')}`));
    const page = await asA(() => read.activityEvents({ limit: 100000 }));
    expect(page.rows).toHaveLength(5000);
  });

  it('holds back rows newer than the settle lag', async () => {
    expect(READ_SETTLE_LAG_MS).toBe(30_000);
    const recent = new Date(Date.now() - READ_SETTLE_LAG_MS / 3);
    tables.userActivityEvent = [event('e1'), event('e2', { createdAt: recent, occurredAt: recent })];
    const page = await asA(() => read.activityEvents({ limit: 10 }));
    expect(page.rows.map((r) => r.id)).toEqual(['e1']);
  });
});

describe('orders', () => {
  it('carry funnelId and visitorId from checkoutSnapshot', async () => {
    tables.order = [
      order('o1', 'S1'),
      order('o2', 'S2', { attribution: { visitorId: 'v-attr' }, updatedAt: new Date('2026-11-03T00:00:00Z') }),
    ];
    tables.paymentIntent = [
      { id: 'pi1', tenantId: 'tA', saleRef: 'S1', checkoutSnapshot: { funnelId: 'f1', visitorId: 'v1', buyer: {} } },
      { id: 'pi2', tenantId: 'tA', saleRef: 'S2', checkoutSnapshot: { funnelId: 'f2', visitorId: null } },
    ];
    const page = await asA(() => read.orders({ limit: 10 }));
    expect(page.rows.map((r) => [r.id, r.funnelId, r.visitorId])).toEqual([
      ['o1', 'f1', 'v1'],
      ['o2', 'f2', 'v-attr'],
    ]);
    expect(page.rows[0]).toMatchObject({ saleRef: 'S1', capturedTotal: 1000, lines: [{ sku: 'a' }], refunds: [] });
    expect(page.rows[0]).not.toHaveProperty('customerEmail');
  });

  it('pages by updatedAt so an updated order comes back after the cursor', async () => {
    tables.order = [order('o1', 'S1'), order('o2', 'S2')];
    const first = await asA(() => read.orders({ limit: 2 }));
    expect(first.next).toEqual({ at: '2026-11-02T00:00:00.000Z', id: 'o2' });
    tables.order[0].updatedAt = new Date('2026-11-05T00:00:00Z');
    const again = await asA(() => read.orders({ after: first.next!, limit: 2 }));
    expect(again.rows.map((r) => r.id)).toEqual(['o1']);
  });

  it('holds back orders updated within the settle lag', async () => {
    tables.order = [order('o1', 'S1'), order('o2', 'S2', { updatedAt: new Date(Date.now() - 1000) })];
    const page = await asA(() => read.orders({ limit: 10 }));
    expect(page.rows.map((r) => r.id)).toEqual(['o1']);
  });

  it('prefers the intent whose snapshot has a visitorId, then the most recent', async () => {
    tables.order = [order('o1', 'S1'), order('o2', 'S2')];
    tables.paymentIntent = [
      { id: 'pi1', tenantId: 'tA', saleRef: 'S1', createdAt: new Date('2026-11-03T00:00:00Z'), checkoutSnapshot: { funnelId: 'f-new', visitorId: null } },
      { id: 'pi2', tenantId: 'tA', saleRef: 'S1', createdAt: new Date('2026-11-01T00:00:00Z'), checkoutSnapshot: { funnelId: 'f-old', visitorId: 'v1' } },
      { id: 'pi3', tenantId: 'tA', saleRef: 'S2', createdAt: new Date('2026-11-01T00:00:00Z'), checkoutSnapshot: { funnelId: 'f-a', visitorId: 'v2' } },
      { id: 'pi4', tenantId: 'tA', saleRef: 'S2', createdAt: new Date('2026-11-02T00:00:00Z'), checkoutSnapshot: { funnelId: 'f-b', visitorId: 'v3' } },
    ];
    const page = await asA(() => read.orders({ limit: 10 }));
    expect(page.rows.map((r) => [r.id, r.funnelId, r.visitorId])).toEqual([['o1', 'f-old', 'v1'], ['o2', 'f-b', 'v3']]);
  });

  it('ordersByVisitors matches the snapshot visitorId and the attribution fallback', async () => {
    tables.order = [order('o1', 'S1'), order('o2', 'S2', { attribution: { visitorId: 'v2' } }), order('o3', 'S3')];
    tables.paymentIntent = [
      { id: 'pi1', tenantId: 'tA', saleRef: 'S1', checkoutSnapshot: { visitorId: 'v1', funnelId: 'f1' } },
      { id: 'pi3', tenantId: 'tA', saleRef: 'S3', checkoutSnapshot: { visitorId: 'v9', funnelId: 'f1' } },
    ];
    const rows = await asA(() => read.ordersByVisitors(['v1', 'v2']));
    expect(rows.map((r) => [r.id, r.visitorId]).sort()).toEqual([['o1', 'v1'], ['o2', 'v2']]);
    expect(await asA(() => read.ordersByVisitors([]))).toEqual([]);
  });

  it('ordersByVisitors rejects more than 1000 visitor ids', async () => {
    const ids = Array.from({ length: 1001 }, (_, i) => `v${i}`);
    await expect(asA(() => read.ordersByVisitors(ids))).rejects.toThrow('at most 1000 visitor ids');
    await expect(asA(() => read.ordersByVisitors(ids.slice(0, 1000)))).resolves.toEqual([]);
  });
});

function intent(id: string, saleRef: string, over: Row = {}): Row {
  return {
    id, tenantId: 'tA', saleRef, provider: 'PAYPAL', status: 'CAPTURED', capturedAt: new Date('2026-11-01T00:05:00Z'),
    checkoutSnapshot: {
      visitorId: 'v1', funnelId: 'f1', host: 'Shop.Test', paymentFlow: 'express',
      buyer: { address: { countryCode: 'US' }, normalized: 'b@x.test' },
      lines: [{ variantExternalId: 'a' }, { variantExternalId: 'b', upsellIndex: 0 }, { variantExternalId: 'c', upsellIndex: 2 }],
    },
    createdAt: new Date('2026-11-01T00:00:00Z'), updatedAt: new Date('2026-11-01T00:05:00Z'), ...over,
  };
}

describe('paymentIntents', () => {
  it('projects the checkout snapshot without buyer contact details', async () => {
    tables.paymentIntent = [intent('pi1', 'S1')];
    const page = await asA(() => read.paymentIntents({ limit: 10 }));
    expect(page.rows).toEqual([{
      id: 'pi1', saleRef: 'S1', visitorId: 'v1', funnelId: 'f1', host: 'shop.test', provider: 'paypal', paymentFlow: 'express',
      status: 'CAPTURED', capturedAt: '2026-11-01T00:05:00.000Z', country: 'US', upsellSteps: [1, 3],
      createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:05:00.000Z',
    }]);
  });

  it('pages by updatedAt and tolerates a missing snapshot', async () => {
    tables.paymentIntent = [
      intent('pi1', 'S1'),
      intent('pi2', 'S2', { checkoutSnapshot: null, provider: 'STRIPE', status: 'REQUIRES_PAYMENT', capturedAt: null, updatedAt: new Date('2026-11-02T00:00:00Z') }),
    ];
    const first = await asA(() => read.paymentIntents({ limit: 1 }));
    expect(first.rows.map((r) => r.id)).toEqual(['pi1']);
    const second = await asA(() => read.paymentIntents({ limit: 1, after: first.next! }));
    expect(second.rows).toMatchObject([{ id: 'pi2', visitorId: null, provider: 'stripe', country: null, upsellSteps: [], capturedAt: null }]);
  });

  it('paymentIntentsByVisitors matches the snapshot visitorId', async () => {
    tables.paymentIntent = [intent('pi1', 'S1'), intent('pi2', 'S2', { checkoutSnapshot: { visitorId: 'v9' } })];
    const rows = await asA(() => read.paymentIntentsByVisitors(['v1']));
    expect(rows.map((r) => r.id)).toEqual(['pi1']);
    await expect(asA(() => read.paymentIntentsByVisitors(Array.from({ length: 1001 }, (_, i) => `v${i}`)))).rejects.toThrow('at most 1000');
  });
});

function conversion(id: string, over: Row = {}): Row {
  return {
    id, tenantId: 'tA', source: 'cake', externalId: `x-${id}`, eventId: `ev-${id}`, visitorId: 'v1', funnelId: 'f1',
    pageId: 'p1', amountMinor: 500, currencyCode: 'USD', occurredAt: new Date('2026-11-01T00:00:00Z'), status: 'approved',
    adsSkipReason: null, adsSentAt: null, createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-02T00:00:00Z'), ...over,
  };
}

describe('external conversions and ads', () => {
  it('externalConversions pages by updatedAt with settle lag', async () => {
    tables.externalConversion = [
      conversion('c1'),
      conversion('c2', { source: 'other' }),
      conversion('c3', { updatedAt: new Date(Date.now() - 1000) }),
    ];
    const first = await asA(() => read.externalConversions({ limit: 2 }));
    expect(first.rows.map((r) => r.id)).toEqual(['c1', 'c2']);
    expect(first.rows[0]).toMatchObject({ occurredAt: '2026-11-01T00:00:00.000Z', adsSentAt: null, adsSkipReason: null });
    expect(first.next).toEqual({ at: '2026-11-02T00:00:00.000Z', id: 'c2' });
    expect((await asA(() => read.externalConversions({ after: first.next!, limit: 2 }))).rows).toEqual([]);
    tables.externalConversion[0].updatedAt = new Date('2026-11-05T00:00:00Z');
    tables.externalConversion[0].adsSentAt = new Date('2026-11-05T00:00:00Z');
    const again = await asA(() => read.externalConversions({ after: first.next!, limit: 2 }));
    expect(again.rows.map((r) => [r.id, r.adsSentAt])).toEqual([['c1', '2026-11-05T00:00:00.000Z']]);
    const bySource = await asA(() => read.externalConversions({ limit: 10, source: 'other' }));
    expect(bySource.rows.map((r) => r.id)).toEqual(['c2']);
  });

  it('externalConversionsByVisitors filters by visitor and throws above 1000', async () => {
    tables.externalConversion = [conversion('c1'), conversion('c2', { visitorId: 'v2' }), conversion('c3', { visitorId: 'v3' })];
    const rows = await asA(() => read.externalConversionsByVisitors(['v1', 'v2']));
    expect(rows.map((r) => r.id)).toEqual(['c1', 'c2']);
    const ids = Array.from({ length: 1001 }, (_, i) => `v${i}`);
    await expect(asA(() => read.externalConversionsByVisitors(ids))).rejects.toThrow('at most 1000');
  });

  it('postbacksByEventIds returns lastError from the latest attempt', async () => {
    tables.postback = [
      { id: 'p1', tenantId: 'tA', destinationId: 'd1', eventId: 'e1', status: 'FAILED', attemptCount: 2, createdAt: new Date(),
        attempts: [{ attempt: 1, at: 1, error: 'timeout' }, { attempt: 2, at: 2, error: 'bad token' }] },
      { id: 'p2', tenantId: 'tA', destinationId: 'd1', eventId: 'e2', status: 'SENT', attemptCount: 1, createdAt: new Date(),
        attempts: [{ attempt: 1, at: 1 }] },
      { id: 'p3', tenantId: 'tA', destinationId: 'd1', eventId: 'e3', status: 'SENT', attemptCount: 1, createdAt: new Date(), attempts: [] },
    ];
    const rows = await asA(() => read.postbacksByEventIds(['e1', 'e2']));
    expect(rows).toEqual([
      { eventId: 'e1', destinationId: 'd1', status: 'FAILED', attemptCount: 2, lastError: 'bad token' },
      { eventId: 'e2', destinationId: 'd1', status: 'SENT', attemptCount: 1, lastError: null },
    ]);
    const ids = Array.from({ length: 1001 }, (_, i) => `e${i}`);
    await expect(asA(() => read.postbacksByEventIds(ids))).rejects.toThrow('at most 1000');
  });

  it('attributionClickIds reads the attr:<visitorId> touch and returns nulls when absent', async () => {
    const id = (platform: string, field: string, value: string, rawParam: string) => ({ platform, field, value, rawParam });
    tables.adAttributionTouch = [{
      id: 'attr:v1', tenantId: 'tA', sessionId: 'v1', expiresAt: new Date(Date.now() + 60_000),
      touch: {
        clickIdentifiers: [id('META', 'fbc', 'fb.1.1700000000000.FB123', 'fbclid'), id('GOOGLE', 'gclid', 'G1', 'gclid'), id('TIKTOK', 'ttclid', 'T1', 'ttclid')],
        fbp: null, ga: null, landingUrl: 'https://x.test/',
      },
    }];
    expect(await asA(() => read.attributionClickIds('v1'))).toEqual({ fbclid: 'FB123', gclid: 'G1', ttclid: 'T1' });
    expect(await asA(() => read.attributionClickIds('nobody'))).toEqual({ fbclid: null, gclid: null, ttclid: null });
  });
});

describe('adMetrics', () => {
  beforeEach(() => {
    tables.adAccountConnection = [
      { id: 'c1', tenantId: 'tA', platform: 'meta', externalAccountId: 'act_1', displayName: 'Main', reportingTimezone: 'America/New_York', credentialKind: 'OAUTH', lastInsightsSyncAt: new Date('2026-11-10T00:00:00Z') },
      { id: 'c2', tenantId: 'tA', platform: 'meta', externalAccountId: 'act_2', displayName: null, reportingTimezone: null, credentialKind: 'TOKEN', lastInsightsSyncAt: null },
    ];
    tables.adCreative = [
      { id: 'cr1', tenantId: 'tA', connectionId: 'c1', platform: 'meta', externalAdId: 'ad1', name: 'Ad 1', campaignExternalId: 'cp1', campaignName: 'Camp', adsetExternalId: 'as1', adsetName: 'Set', autoFunnelId: 'f-auto', manualFunnelId: 'f-manual' },
      { id: 'cr2', tenantId: 'tA', connectionId: 'c1', platform: 'meta', externalAdId: 'ad2', name: 'Ad 2', campaignExternalId: null, campaignName: null, adsetExternalId: null, adsetName: null, autoFunnelId: 'f-auto', manualFunnelId: null },
    ];
    tables.adDailyMetric = [
      { id: 'm1', tenantId: 'tA', creativeId: 'cr1', date: new Date('2026-11-01T00:00:00Z'), currency: 'USD', spendMinor: 500, impressions: 100, clicks: 10, linkClicks: 7 },
      { id: 'm2', tenantId: 'tA', creativeId: 'cr2', date: new Date('2026-11-02T00:00:00Z'), currency: 'USD', spendMinor: 300, impressions: 50, clicks: 5, linkClicks: null },
      { id: 'm3', tenantId: 'tA', creativeId: 'cr2', date: new Date('2026-11-09T00:00:00Z'), currency: 'USD', spendMinor: 1, impressions: 1, clicks: 1, linkClicks: null },
    ];
  });

  it('prefers manualFunnelId over autoFunnelId', async () => {
    const { rows, truncated, fallbackAccounts } = await asA(() => read.adMetrics({ from: '2026-11-01', to: '2026-11-02' }));
    expect(truncated).toBe(false);
    expect(fallbackAccounts).toEqual([]);
    expect(rows).toEqual([
      { connectionId: 'c1', platform: 'meta', accountId: 'act_1', accountName: 'Main', accountTimezone: 'America/New_York', currency: 'USD', date: '2026-11-01', dayZone: 'America/New_York', campaignId: 'cp1', campaignName: 'Camp', adsetId: 'as1', adsetName: 'Set', adId: 'ad1', adName: 'Ad 1', funnelId: 'f-manual', spendMinor: 500, impressions: 100, clicks: 10, linkClicks: 7 },
      { connectionId: 'c1', platform: 'meta', accountId: 'act_1', accountName: 'Main', accountTimezone: 'America/New_York', currency: 'USD', date: '2026-11-02', dayZone: 'America/New_York', campaignId: null, campaignName: null, adsetId: null, adsetName: null, adId: 'ad2', adName: 'Ad 2', funnelId: 'f-auto', spendMinor: 300, impressions: 50, clicks: 5, linkClicks: null },
    ]);
  });

  it('excludes nothing by credentialKind', async () => {
    tables.adCreative.push({ id: 'cr3', tenantId: 'tA', connectionId: 'c2', platform: 'meta', externalAdId: 'ad3', name: 'Ad 3', campaignExternalId: null, campaignName: null, adsetExternalId: null, adsetName: null, autoFunnelId: null, manualFunnelId: null });
    tables.adDailyMetric.push({ id: 'm4', tenantId: 'tA', creativeId: 'cr3', date: new Date('2026-11-01T00:00:00Z'), currency: 'EUR', spendMinor: 9, impressions: 1, clicks: 0, linkClicks: null });
    const { rows } = await asA(() => read.adMetrics({ from: '2026-11-01', to: '2026-11-01' }));
    expect(rows.map((r) => [r.adId, r.connectionId, r.accountName, r.funnelId])).toEqual([['ad1', 'c1', 'Main', 'f-manual'], ['ad3', 'c2', null, null]]);
  });

  it('skips metrics whose connection is missing', async () => {
    tables.adCreative.push({ id: 'cr9', tenantId: 'tA', connectionId: 'gone', platform: 'meta', externalAdId: 'ad9', name: 'Ad 9', campaignExternalId: null, campaignName: null, adsetExternalId: null, adsetName: null, autoFunnelId: null, manualFunnelId: null });
    tables.adDailyMetric.push({ id: 'm9', tenantId: 'tA', creativeId: 'cr9', date: new Date('2026-11-01T00:00:00Z'), currency: 'USD', spendMinor: 9, impressions: 1, clicks: 0, linkClicks: null });
    const { rows } = await asA(() => read.adMetrics({ from: '2026-11-01', to: '2026-11-01' }));
    expect(rows.map((r) => r.adId)).toEqual(['ad1']);
  });

  it('caps adMetrics at 50000 rows and flags truncation', async () => {
    tables.adDailyMetric = Array.from({ length: 50_001 }, (_, i) => ({ id: `m${String(i).padStart(6, '0')}`, tenantId: 'tA', creativeId: 'cr1', date: new Date('2026-11-01T00:00:00Z'), currency: 'USD', spendMinor: 1, impressions: 1, clicks: 1, linkClicks: null }));
    const { rows, truncated } = await asA(() => read.adMetrics({ from: '2026-11-01', to: '2026-11-01' }));
    expect(rows).toHaveLength(50_000);
    expect(truncated).toBe(true);
  });

  it('adSyncStatus counts OAuth connections and the latest sync', async () => {
    expect(await asA(() => read.adSyncStatus())).toEqual({ oauthConnections: 1, lastSyncAt: '2026-11-10T00:00:00.000Z', lastRunAt: null, syncing: false });
  });

  it('adSyncStatus reports syncing only for a recent unfinished run', async () => {
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
    tables.adSyncRun = [
      { id: 'r1', tenantId: 'tA', status: 'RUNNING', startedAt: minutesAgo(40) },
      { id: 'r2', tenantId: 'tA', status: 'OK', startedAt: minutesAgo(1) },
    ];
    expect(await asA(() => read.adSyncStatus())).toMatchObject({ syncing: false, lastRunAt: (tables.adSyncRun[1].startedAt as Date).toISOString() });
    tables.adSyncRun.push({ id: 'r3', tenantId: 'tA', status: 'RUNNING', startedAt: minutesAgo(2) });
    expect((await asA(() => read.adSyncStatus())).syncing).toBe(true);
    tables.adSyncRun.push({ id: 'r4', tenantId: 'tB', status: 'RUNNING', startedAt: minutesAgo(1) });
    tables.adSyncRun = tables.adSyncRun.filter((r) => r.tenantId === 'tB');
    expect((await asA(() => read.adSyncStatus())).syncing).toBe(false);
  });
});

describe('reads are tenant-scoped', () => {
  it('rows of tenant B are invisible under tenant A', async () => {
    tables.userActivityEvent = [event('e1'), event('e2', { tenantId: 'tB' })];
    tables.order = [order('o1', 'S1'), order('o2', 'S2', { tenantId: 'tB' })];
    tables.funnel = [
      { id: 'f1', tenantId: 'tA', name: 'A', tags: ['vip'], steps: [{ stepSlug: 'lp', pageId: 'p1' }] },
      { id: 'f2', tenantId: 'tB', name: 'B', steps: [] },
    ];
    heldTags.set('f1', { name: ['vip'], Project: ['A'] });
    tables.pageEngagement = [
      { id: 'pe1', tenantId: 'tA', visitorId: 'v1', pageId: 'p1', maxScrollPct: 80, viewportPct: 20, activeMs: 3000, occurredAt: new Date('2026-11-01T01:00:00Z') },
      { id: 'pe2', tenantId: 'tB', visitorId: 'v2', pageId: 'p1', maxScrollPct: 10, viewportPct: 20, activeMs: 1, occurredAt: new Date('2026-11-01T01:00:00Z') },
    ];
    tables.page = [
      { id: 'p1', tenantId: 'tB', status: 'PUBLISHED', editorType: 'PUCK', publishedData: { content: [] }, draftData: null, htmlContent: null, draftHtml: null, settings: null, draftSettings: null },
    ];
    expect((await asA(() => read.activityEvents({ limit: 10 }))).rows.map((r) => r.id)).toEqual(['e1']);
    expect((await asA(() => read.orders({ limit: 10 }))).rows.map((r) => r.id)).toEqual(['o1']);
    expect(await asA(() => read.funnels())).toEqual([{ id: 'f1', name: 'A', tags: ['vip'], attributes: { name: ['vip'], Project: ['A'] }, steps: [{ pageId: 'p1', stepSlug: 'lp' }], firstPageId: 'p1', url: null }]);
    expect(await asA(() => read.pageEngagement({ pageId: 'p1', from: '2026-11-01T00:00:00Z', to: '2026-11-02T00:00:00Z' })))
      .toEqual({ rows: [{ visitorId: 'v1', maxScrollPct: 80, viewportPct: 20, activeMs: 3000 }], truncated: false });
    expect(await asA(() => read.pageContent('p1'))).toBeNull();
  });
});

describe('funnels', () => {
  it('names the first page in workflow order', async () => {
    tables.funnel = [
      { id: 'f1', tenantId: 'tA', name: 'A', steps: [{ stepSlug: 'pay', pageId: 'co' }, { stepSlug: 'lp', pageId: 'lp' }] },
      { id: 'f2', tenantId: 'tA', name: 'Empty', steps: [] },
    ];
    tables.page = [
      { id: 'co', tenantId: 'tA', type: 'CHECKOUT' },
      { id: 'lp', tenantId: 'tA', type: 'CUSTOM' },
    ];
    expect((await asA(() => read.funnels())).map((f) => [f.id, f.firstPageId])).toEqual([['f1', 'lp'], ['f2', null]]);
  });

  it('lists the tag keys of a type', async () => {
    expect(await asA(() => read.tagKeys('funnel'))).toEqual(funnelKeys);
  });

  it('carry the funnel URL', async () => {
    tables.funnel = [{ id: 'f1', tenantId: 'tA', name: 'A', tags: [], createdAt: 1, steps: [], urlPath: 'sale', urlDomain: { id: 'd', host: 'shop.com' } }];
    expect((await asA(() => read.funnels()))[0].url).toEqual({ host: 'shop.com', path: 'sale' });
  });
});

describe('page, catalog and payment reads', () => {
  it('pageEngagement narrows by visitorIds and range', async () => {
    heldTags.set('f1', { name: ['vip'], Project: ['A'] });
    tables.pageEngagement = [
      { id: 'pe1', tenantId: 'tA', visitorId: 'v1', pageId: 'p1', maxScrollPct: 80, viewportPct: 20, activeMs: 3000, occurredAt: new Date('2026-11-01T01:00:00Z') },
      { id: 'pe2', tenantId: 'tA', visitorId: 'v2', pageId: 'p1', maxScrollPct: 10, viewportPct: 20, activeMs: 1, occurredAt: new Date('2026-11-01T01:00:00Z') },
      { id: 'pe3', tenantId: 'tA', visitorId: 'v1', pageId: 'p1', maxScrollPct: 10, viewportPct: 20, activeMs: 1, occurredAt: new Date('2026-11-03T00:00:00Z') },
    ];
    const rows = await asA(() => read.pageEngagement({ pageId: 'p1', from: '2026-11-01T00:00:00Z', to: '2026-11-02T00:00:00Z', visitorIds: ['v1'] }));
    expect(rows).toEqual({ rows: [{ visitorId: 'v1', maxScrollPct: 80, viewportPct: 20, activeMs: 3000 }], truncated: false });
  });

  it('pageEngagement rejects more than 5000 visitor ids and caps rows at 50000', async () => {
    const range = { pageId: 'p1', from: '2026-11-01T00:00:00Z', to: '2026-11-02T00:00:00Z' };
    const ids = Array.from({ length: 5001 }, (_, i) => `v${i}`);
    await expect(asA(() => read.pageEngagement({ ...range, visitorIds: ids }))).rejects.toThrow('at most 5000 visitor ids');
    tables.pageEngagement = Array.from({ length: 50_001 }, (_, i) => ({ id: `pe${String(i).padStart(6, '0')}`, tenantId: 'tA', visitorId: `v${i}`, pageId: 'p1', maxScrollPct: 1, viewportPct: 1, activeMs: 1, occurredAt: new Date('2026-11-01T01:00:00Z') }));
    const result = await asA(() => read.pageEngagement(range));
    expect(result.rows).toHaveLength(50_000);
    expect(result.truncated).toBe(true);
  });

  it('pageContent returns published content and whether the draft differs', async () => {
    const base = { tenantId: 'tA', editorType: 'PUCK', htmlContent: null, draftHtml: null, settings: null, draftSettings: null };
    tables.page = [
      { ...base, id: 'p1', status: 'PUBLISHED', publishedData: { content: [1] }, draftData: { content: [2] } },
      { ...base, id: 'p2', status: 'PUBLISHED', publishedData: { content: [1] }, draftData: { content: [1] } },
      { ...base, id: 'p3', status: 'DRAFT', publishedData: null, draftData: { content: [1] } },
      { ...base, id: 'p4', status: 'PUBLISHED', editorType: 'HTML', htmlContent: '<p>a</p>', draftHtml: '<p>b</p>', publishedData: null, draftData: null },
    ];
    expect(await asA(() => read.pageContent('p1'))).toEqual({ published: { content: [1] }, draftDiffers: true });
    expect(await asA(() => read.pageContent('p2'))).toEqual({ published: { content: [1] }, draftDiffers: false });
    expect(await asA(() => read.pageContent('p3'))).toEqual({ published: null, draftDiffers: true });
    expect(await asA(() => read.pageContent('p4'))).toEqual({ published: { html: '<p>a</p>', settings: null }, draftDiffers: true });
    expect(await asA(() => read.pageContent('missing'))).toBeNull();
  });

  it('catalogProducts groups variant refs under their product', async () => {
    tables.catalogProductView = [
      { id: 'pv1', tenantId: 'tA', externalProductRef: 'prod-1', title: 'Shirt', deletedAtSource: null },
      { id: 'pv2', tenantId: 'tA', externalProductRef: 'prod-2', title: 'Gone', deletedAtSource: new Date() },
    ];
    tables.catalogVariantView = [
      { id: 'vv1', tenantId: 'tA', productViewId: 'pv1', externalVariantRef: 'var-1' },
      { id: 'vv2', tenantId: 'tA', productViewId: 'pv1', externalVariantRef: 'var-2' },
      { id: 'vv3', tenantId: 'tA', productViewId: 'pv2', externalVariantRef: 'var-3' },
    ];
    expect(await asA(() => read.catalogProducts())).toEqual([{ productId: 'prod-1', title: 'Shirt', variantIds: ['var-1', 'var-2'] }]);
  });

  it('paymentErrors reads payment_error events of the funnel in range, newest first', async () => {
    tables.userActivityEvent = [
      event('e1', { kind: 'payment_error', metadata: { provider: 'stripe', message: 'declined' }, occurredAt: new Date('2026-11-01T01:00:00Z') }),
      event('e2', { kind: 'payment_error', metadata: { provider: 'paypal', message: null }, occurredAt: new Date('2026-11-01T02:00:00Z') }),
      event('e3', { kind: 'payment_error', funnelId: 'f2', metadata: { provider: 'x' } }),
      event('e4', { kind: 'page_view' }),
      event('e5', { kind: 'payment_error', metadata: null, occurredAt: new Date('2026-11-05T00:00:00Z') }),
    ];
    const rows = await asA(() => read.paymentErrors({ funnelId: 'f1', from: '2026-11-01T00:00:00Z', to: '2026-11-02T00:00:00Z', limit: 10 }));
    expect(rows).toEqual([
      { occurredAt: '2026-11-01T02:00:00.000Z', provider: 'paypal', message: null },
      { occurredAt: '2026-11-01T01:00:00.000Z', provider: 'stripe', message: 'declined' },
    ]);
  });
});

describe('llm port', () => {
  const llm = makePluginLlmPort();

  it('resolve throws LlmNotConfiguredError when no text model', async () => {
    llmModels = [{ type: 'image', provider: 'openai', name: 'img', modelId: 'x', baseUrl: 'https://a.test', apiKey: 'k' }];
    await expect(asA(() => llm.resolve())).rejects.toBeInstanceOf(LlmNotConfiguredError);
  });

  it('textModels lists text models with their default flag', async () => {
    llmModels = [
      { type: 'text', provider: 'openai', name: 'fast', modelId: 'a', baseUrl: 'https://a.test', apiKey: 'k', isDefault: true },
      { type: 'text', provider: 'openai', name: 'slow', modelId: 'b', baseUrl: 'https://a.test', apiKey: 'k' },
      { type: 'image', provider: 'openai', name: 'img', modelId: 'c', baseUrl: 'https://a.test', apiKey: 'k' },
    ];
    expect(await asA(() => llm.textModels())).toEqual([{ name: 'fast', isDefault: true }, { name: 'slow', isDefault: false }]);
    const resolved = await asA(() => llm.resolve('slow'));
    expect(resolved.modelId).toBe('b');
    expect(resolved).not.toHaveProperty('protocol');
  });
});
