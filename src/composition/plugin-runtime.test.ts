import { describe, it, expect, vi, beforeEach } from 'vitest';

const enqueue = vi.fn(async () => ({ jobId: 'j1', deduped: false }));
const registered = new Map<string, (payload: unknown, ctx: unknown) => Promise<unknown>>();
const findMany = vi.fn();

vi.mock('./make-platform', () => ({
  makePlatform: () => ({ enqueueJob: { enqueue } }),
  registerJobHandler: (kind: string, handler: (payload: unknown, ctx: unknown) => Promise<unknown>) => {
    if (!registered.has(kind)) registered.set(kind, handler);
  },
}));
vi.mock('../lib/db', () => ({ getBasePrisma: () => ({ userActivityEvent: { findMany } }) }));
vi.mock('../lib/config/get-config', () => ({ getConfig: vi.fn(async () => ({ on: true })) }));
const safeFetchMock = vi.fn(async (..._args: unknown[]) => new Response('ok'));
vi.mock('../lib/utils/safe-url', () => ({ safeFetch: (...args: unknown[]) => safeFetchMock(...args) }));
const recordActivity = vi.fn(async (_input: unknown) => ({ stored: 1 }));
vi.mock('./analytics/make-activity', () => ({ makeActivityIngest: () => ({ recordActivity }) }));

const heartbeatDelegate = { findMany: vi.fn(async () => [{ id: 'h1' }]) };
vi.mock('../modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({ pluginHeartbeat: heartbeatDelegate }),
}));

const cacheStore = new Map<string, { value: unknown; ttl?: number }>();
vi.mock('../lib/adapters/cache', () => ({
  getCache: () => ({
    get: async (k: string) => (cacheStore.has(k) ? cacheStore.get(k)!.value : null),
    set: async (k: string, value: unknown, ttl?: number) => { cacheStore.set(k, { value, ttl }); },
    delete: async (k: string) => { cacheStore.delete(k); },
  }),
}));
let tenant = 't1';
vi.mock('../lib/tenant/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/tenant/context')>()),
  getCurrentTenantId: () => tenant,
}));
const replaceField = vi.fn(async (..._args: string[]) => 'updated');
const listAccounts = vi.fn(async (provider?: string) => [
  { id: 'a1', provider, isActive: true, settings: { mode: 'sandbox' } },
  { id: 'a2', provider, isActive: false, settings: { mode: 'live' } },
  { id: 'a3', provider, isActive: true, settings: { mode: 'live', flag: true } },
]);
const credentials = vi.fn(async (id: string) => ({ appSecret: `sec-${id}` }));
vi.mock('../lib/payments/accounts', () => ({
  replacePaymentAccountField: (...args: string[]) => replaceField(...args),
  listPaymentAccounts: (provider?: string) => listAccounts(provider),
  getPaymentAccountCredentials: (id: string) => credentials(id),
}));

const tags = { attributesOf: vi.fn(async () => new Map([['x/1', { Owner: ['Maria'] }]])), set: vi.fn(async () => ({ Owner: ['Maria'] })) };
vi.mock('./make-tags', () => ({ makeTags: () => tags }));

const sweeps: Array<{ name: string; schedule: unknown }> = [];
vi.mock('../lib/cron/run-sweep', () => ({
  runSweep: vi.fn(async (name: string, fn: () => Promise<unknown>, schedule: unknown) => {
    sweeps.push({ name, schedule });
    try {
      return await fn();
    } catch {
      return undefined;
    }
  }),
}));

import { TagValidationError } from '../lib/funnels/tags';
import { registerPlugins } from '../integration/register-plugins';
import { resetUiAndPolicyRegistry } from '../lib/plugins/registry';
import type { PluginConversion } from '../lib/plugins/types';
import { setPluginPaymentProviders } from '../lib/plugins/payment-providers';
import {
  dispatchPluginConversion,
  hasConversionSubscribers,
  loadVisitedUrls,
  makePluginRuntime,
  registerPluginJobHandlers,
  runPluginCrons,
} from './plugin-runtime';

const conversion: PluginConversion = {
  kind: 'purchase',
  conversionId: 'S1',
  saleRef: 'S1',
  amountMinor: 100,
  currencyCode: 'USD',
  visitedUrls: [],
  occurredAt: '2026-09-28T00:00:00.000Z',
};

describe('plugin runtime', () => {
  beforeEach(() => {
    resetUiAndPolicyRegistry();
    registered.clear();
    enqueue.mockClear();
    listAccounts.mockClear();
    findMany.mockReset();
    sweeps.length = 0;
  });

  it('reports no subscribers when no plugin listens', async () => {
    expect(hasConversionSubscribers()).toBe(false);
    await expect(dispatchPluginConversion(conversion)).resolves.toBeUndefined();
  });

  it('hands each subscriber a runtime whose enqueueJob reaches the core queue', async () => {
    registerPlugins([
      {
        name: 'p',
        version: '1.0.0',
        jobHandlers: { 'plugin.p.send': async () => null },
        onConversion: async (c, rt) => {
          expect(await rt.getConfig('p.config')).toEqual({ on: true });
          await rt.enqueueJob('plugin.p.send', `p:${c.conversionId}`, { label: 'x' });
        },
      },
    ]);

    await dispatchPluginConversion(conversion);

    expect(registered.has('plugin.p.send')).toBe(true);
    expect(enqueue).toHaveBeenCalledWith({ kind: 'plugin.p.send', idempotencyKey: 'p:S1', payload: { label: 'x' }, maxAttempts: 12 });
  });

  it('runs every subscriber and rethrows when any failed so delivery is retried', async () => {
    const second = vi.fn(async () => {});
    registerPlugins([
      { name: 'bad', version: '1.0.0', onConversion: async () => { throw new Error('boom'); } },
      { name: 'good', version: '1.0.0', onConversion: second },
    ]);

    await expect(dispatchPluginConversion(conversion)).rejects.toThrow(/1 plugin conversion subscriber/);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('wraps plugin job handlers so they receive the payload and a runtime', async () => {
    const handle = vi.fn(async (payload: unknown, rt: { fetch: (u: string) => Promise<Response> }) => {
      const res = await rt.fetch('https://t.example.com');
      return { payload, status: res.status };
    });
    registerPlugins([{ name: 'p', version: '1.0.0', jobHandlers: { 'plugin.p.send': handle as never } }]);
    registerPluginJobHandlers();

    const result = await registered.get('plugin.p.send')!({ a: 1 }, { jobId: 'j', tenantId: 't', externalRef: null });
    expect(result).toEqual({ payload: { a: 1 }, status: 200 });
  });

  it('returns deduplicated visited urls newest first and skips the query without a visitor', async () => {
    findMany.mockResolvedValue([{ url: 'https://a/2' }, { url: 'https://a/1' }, { url: 'https://a/2' }]);
    expect(await loadVisitedUrls('t', 'v1')).toEqual(['https://a/2', 'https://a/1']);
    expect(findMany.mock.calls[0][0]).toMatchObject({ where: { tenantId: 't', visitorId: 'v1' }, orderBy: { occurredAt: 'desc' } });

    expect(await loadVisitedUrls('t', undefined)).toEqual([]);
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('gives a plugin the tenant-scoped delegate of a model it declared, and nothing else', async () => {
    const schemaExtension = 'model PluginHeartbeat {\n  id String @id\n  tenantId String\n  missing Int\n}\nmodel PluginGhost {\n  id String @id\n  tenantId String\n}\n';
    registerPlugins([{ name: 'hb', version: '1.0.0', schemaExtension }]);
    const rt = makePluginRuntime('hb');

    expect(await rt.model('PluginHeartbeat').findMany()).toEqual([{ id: 'h1' }]);
    expect(() => rt.model('Job')).toThrow(/did not declare model Job/);
    expect(() => makePluginRuntime('other').model('PluginHeartbeat')).toThrow(/did not declare/);
    expect(() => rt.model('PluginGhost')).toThrow(/missing from the Prisma client/);
  });

  it('runs each plugin cron as its own sweep with its declared schedule, isolating failures', async () => {
    const good = vi.fn(async (rt: { logger: unknown }) => void rt.logger);
    registerPlugins([
      {
        name: 'p',
        version: '1.0.0',
        crons: [
          { name: 'plugin.p.fail', intervalMs: 300_000, run: async () => { throw new Error('boom'); } },
          { name: 'plugin.p.ok', intervalMs: 600_000, lockTtlSeconds: 30, run: good as never },
        ],
      },
    ]);

    expect(await runPluginCrons()).toBe(1);
    expect(good).toHaveBeenCalledTimes(1);
    expect(sweeps).toEqual([
      { name: 'plugin.p.fail', schedule: { intervalMs: 300_000, lockTtlSeconds: 300 } },
      { name: 'plugin.p.ok', schedule: { intervalMs: 600_000, lockTtlSeconds: 30 } },
    ]);
  });

  it('runs nothing when no plugin declares a cron', async () => {
    expect(await runPluginCrons()).toBe(0);
    expect(sweeps).toEqual([]);
  });

  it('runs plugin crons only on the */5 invocation of a coinciding minute', async () => {
    const run = vi.fn(async () => {});
    registerPlugins([{ name: 'p', version: '1.0.0', crons: [{ name: 'plugin.p.tick', intervalMs: 300_000, run }] }]);

    expect(await runPluginCrons('*/10 * * * *')).toBe(0);
    expect(await runPluginCrons('*/30 * * * *')).toBe(0);
    expect(run).not.toHaveBeenCalled();
    expect(await runPluginCrons('*/5 * * * *')).toBe(1);
    expect(await runPluginCrons()).toBe(1);
    expect(run).toHaveBeenCalledTimes(2);
  });
});


describe('plugin runtime cache and payment config', () => {
  beforeEach(() => {
    cacheStore.clear();
    tenant = 't1';
    listAccounts.mockClear();
    setPluginPaymentProviders(new Map([['ACME', { pluginName: 'p-acme', provider: {} as never }]]));
  });

  it('scopes cache keys by plugin and tenant', async () => {
    await makePluginRuntime('p-a').cache.set('k', { v: 1 }, 120);
    expect(cacheStore.get('plugin:p-a:t1:k')).toEqual({ value: { v: 1 }, ttl: 120 });
    expect(await makePluginRuntime('p-a').cache.get('k')).toEqual({ v: 1 });
    expect(await makePluginRuntime('p-b').cache.get('k')).toBeNull();
    tenant = 't2';
    expect(await makePluginRuntime('p-a').cache.get('k')).toBeNull();
    tenant = 't1';
    await makePluginRuntime('p-a').cache.delete('k');
    expect(cacheStore.has('plugin:p-a:t1:k')).toBe(false);
  });

  it('returns account-level config of every active account of the plugin own provider', async () => {
    expect(await makePluginRuntime('p-acme').paymentAccounts('ACME')).toEqual([
      { id: 'a1', config: { mode: 'sandbox', appSecret: 'sec-a1' } },
      { id: 'a3', config: { mode: 'live', flag: true, appSecret: 'sec-a3' } },
    ]);
    expect(listAccounts).toHaveBeenCalledWith('ACME');
  });

  it('limits writes to opted-in, non-secret fields of the owning provider', async () => {
    setPluginPaymentProviders(new Map([['ACME', { pluginName: 'p-acme', provider: {
      writableAccountFields: ['rules', 'token', 'hidden', 'unknown'],
      registration: { formFields: [
        { key: 'rules', type: 'textarea' }, { key: 'url', type: 'text' },
        { key: 'token', type: 'password' }, { key: 'hidden', type: 'text', secret: true },
      ] },
    } as never }]]));
    const runtime = makePluginRuntime('p-acme');
    for (const field of ['url', 'token', 'hidden', 'unknown']) {
      await expect(runtime.replacePaymentAccountField('ACME', 'a1', field, 'a', 'b')).rejects.toThrow(/not writable/);
    }
    await expect(makePluginRuntime('other').replacePaymentAccountField('ACME', 'a1', 'rules', 'a', 'b')).rejects.toThrow(/not writable/);
    await expect(runtime.replacePaymentAccountField('PAYPAL', 'a1', 'rules', 'a', 'b')).rejects.toThrow(/not writable/);
    expect(replaceField).not.toHaveBeenCalled();
    expect(await runtime.replacePaymentAccountField('ACME', 'a1', 'rules', 'a', 'b')).toBe('updated');
    expect(replaceField).toHaveBeenCalledWith('ACME', 'a1', 'rules', 'a', 'b');
  });

  it('refuses payment accounts of another plugin or a built-in provider', async () => {
    await expect(makePluginRuntime('p-other').paymentAccounts('ACME')).rejects.toThrow(/payment provider ACME is not registered by plugin p-other/);
    await expect(makePluginRuntime('p-acme').paymentAccounts('STRIPE')).rejects.toThrow(/not registered by plugin p-acme/);
    expect(listAccounts).not.toHaveBeenCalled();
  });
});

describe('plugin runtime activity events and fetch', () => {
  const event = { visitorId: 'v1', funnelId: 'f1', pageId: null, url: 'https://a/x', occurredAt: '2026-11-17T00:00:00.000Z' };

  beforeEach(() => {
    recordActivity.mockClear();
    safeFetchMock.mockClear();
  });

  it('rejects core kinds other than outbound_click', async () => {
    const rt = makePluginRuntime('p');
    await expect(rt.recordActivityEvent({ ...event, kind: 'page_view' })).rejects.toThrow(/cannot record/);
    await expect(rt.recordActivityEvent({ ...event, kind: 'plugin:other:x' })).rejects.toThrow(/cannot record/);
    expect(recordActivity).not.toHaveBeenCalled();
  });

  it('stores outbound_click and plugin-namespaced kinds through the activity ingest', async () => {
    const rt = makePluginRuntime('p');
    await rt.recordActivityEvent({ ...event, kind: 'outbound_click' });
    await rt.recordActivityEvent({ ...event, kind: 'plugin:p:x' });
    expect(recordActivity).toHaveBeenCalledTimes(2);
    expect(recordActivity).toHaveBeenNthCalledWith(1, { events: [{ ...event, kind: 'outbound_click' }] });
    expect(recordActivity).toHaveBeenNthCalledWith(2, { events: [{ ...event, kind: 'plugin:p:x' }] });
  });

  it('throws when the ingest drops the event', async () => {
    recordActivity.mockResolvedValueOnce({ stored: 0 });
    await expect(makePluginRuntime('p').recordActivityEvent({ ...event, kind: 'outbound_click' })).rejects.toThrow(/rejected/);
  });

  it('passes PUT through to safeFetch', async () => {
    await makePluginRuntime('p').fetch('https://t.example.com', { method: 'PUT', body: '{}' });
    expect(safeFetchMock.mock.calls[0][1]).toMatchObject({ method: 'PUT', body: '{}' });
  });
});

describe('plugin runtime tags', () => {
  const taggable = (name: string, type: `plugin:${string}`) => ({ name, version: '1.0.0', taggables: [{ type, label: 'Things', plural: 'things', labels: async () => new Map() }] });
  beforeEach(() => {
    vi.clearAllMocks();
    resetUiAndPolicyRegistry();
    registerPlugins([taggable('p', 'plugin:thing'), taggable('q', 'plugin:other')]);
  });

  it('reads and writes the tags of its own type', async () => {
    const rt = makePluginRuntime('p');
    expect((await rt.tags.attributes('plugin:thing', ['x/1'])).get('x/1')).toEqual({ Owner: ['Maria'] });
    expect(tags.attributesOf).toHaveBeenCalledWith('plugin:thing', ['x/1']);
    expect(await rt.tags.set('plugin:thing', 'x/1', { Owner: ['maria'] }, 'Thing 1')).toEqual({ Owner: ['Maria'] });
    expect(tags.set).toHaveBeenCalledWith('plugin:thing', 'x/1', { Owner: ['maria'] }, 'Thing 1');
  });

  it('refuses a type of another plugin or a core type', async () => {
    const rt = makePluginRuntime('p');
    for (const type of ['plugin:other', 'order'] as never[]) {
      await expect(rt.tags.attributes(type, ['x'])).rejects.toThrow(`plugin p did not register taggable type ${type}`);
      await expect(rt.tags.set(type, 'x', {})).rejects.toThrow(`plugin p did not register taggable type ${type}`);
    }
    expect(tags.set).not.toHaveBeenCalled();
  });

  it('passes a broken rule on under its error name', async () => {
    tags.set.mockRejectedValueOnce(new TagValidationError('"Owner" takes one value'));
    await expect(makePluginRuntime('p').tags.set('plugin:thing', 'x', { Owner: ['a', 'b'] })).rejects.toMatchObject({ name: 'TagValidationError', message: '"Owner" takes one value' });
  });
});
