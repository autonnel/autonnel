import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Audit rows are covered by the *.audit tests; here they would only hit the dummy test database.
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: () => undefined,
}));
vi.mock('@/lib/audit/snapshot', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/snapshot')>()),
  auditPagesBefore: async (pageIds: string[]) => ({ pageIds }),
  auditFunnelBefore: async () => ({ name: null, pageIds: [] }),
  auditDomainBefore: async () => ({ host: null, pageIds: [] }),
  recordDomainAudit: async () => undefined,
  recordDomainSettings: async () => undefined,
}));

type Account = { id: string; provider: string; name: string; credentials: string; settings: object; isActive: boolean };
type Binding = { domainId: string; provider: string; accountId: string; settings: Record<string, string> };

const h = vi.hoisted(() => ({
  accounts: [] as Account[],
  bindings: [] as Binding[],
  domains: new Set<string>(),
  denied: new Set<string>(),
}));

vi.mock('@/modules/identity/application/principal-resolution', () => {
  class ForbiddenError extends Error {}
  return {
    ForbiddenError,
    requireFeature: (key: string) => {
      if (h.denied.has(key)) throw new ForbiddenError(key);
    },
  };
});
vi.mock('@/modules/identity/domain/feature-key', () => ({ toFeatureKey: (k: string) => k }));
vi.mock('@/lib/services/credentials-crypto', () => ({
  encryptCredentials: (v: unknown) => JSON.stringify(v),
  decryptCredentials: (v: string) => JSON.parse(v),
}));
vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => {
  const withBindings = (a: Account) => ({
    ...a,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    bindings: h.bindings.filter((b) => b.accountId === a.id).map((b) => ({ domain: { id: b.domainId, host: `${b.domainId}.test` } })),
  });
  const prisma = {
    domain: { findFirst: async ({ where }: any) => (h.domains.has(where.id) ? { id: where.id } : null) },
    paymentAccount: {
      findMany: async ({ where }: any) => h.accounts.filter((a) => !where?.provider || a.provider === where.provider).map(withBindings),
      findFirst: async ({ where }: any) => h.accounts.find((a) => a.id === where.id) ?? null,
    },
    domainPaymentAccount: {
      findMany: async ({ where }: any) =>
        h.bindings
          .filter((b) => b.domainId === where.domainId)
          .map((b) => ({ ...b, account: h.accounts.find((a) => a.id === b.accountId)! })),
      deleteMany: async ({ where }: any) => {
        h.bindings = h.bindings.filter((b) => !(b.domainId === where.domainId && b.provider === where.provider));
      },
      upsert: async ({ where, create, update }: any) => {
        const { domainId, provider } = where.domainId_provider;
        const existing = h.bindings.find((b) => b.domainId === domainId && b.provider === provider);
        if (existing) Object.assign(existing, update);
        else h.bindings.push(create);
      },
    },
  };
  return { getTenantPrisma: () => prisma };
});

import { registerPaymentProvider } from '@/lib/adapters/payment/registry';
import { GET, PUT } from '../payment';

function call(handler: unknown, method: string, opts: { id?: string; body?: unknown } = {}) {
  const id = opts.id ?? 'd1';
  return (handler as any)({
    request: new Request(`http://x/api/settings/domains/${id}/payment`, {
      method,
      headers: opts.body !== undefined ? { 'content-type': 'application/json' } : {},
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }),
    params: { id },
    locals: {},
  }) as Promise<Response>;
}

const account = (id: string, provider: string, extra: Partial<Account> = {}, credentials: Record<string, string> = {}): Account => ({
  id,
  provider,
  name: `${provider} ${id}`,
  credentials: JSON.stringify(credentials),
  settings: {},
  isActive: true,
  ...extra,
});

beforeAll(() => {
  registerPaymentProvider({
    paymentMethod: 'photonpay',
    dbProvider: 'PHOTONPAY',
    eventTypes: { clickEvents: [], successEvents: [], errorEvent: 'PHOTONPAY_ERROR' },
    display: { label: 'PhotonPay', badgeClass: '' },
    displayName: 'PhotonPay Cashier',
    formFields: [{ key: 'appId', label: 'App ID', type: 'text' }],
    bindingFields: [{ key: 'siteId', label: 'Site ID', type: 'text', hint: 'Payments > Site Management' }],
    details: {},
    statsColumns: [],
  });
});

beforeEach(() => {
  h.accounts = [
    account('pp1', 'PHOTONPAY', {}, { appId: 'app', appSecret: 'secret', siteId: 'legacy-site' }),
    account('pp2', 'PHOTONPAY', { isActive: false }),
  ];
  h.bindings = [];
  h.domains = new Set(['d1']);
  h.denied.clear();
});

describe('/api/settings/domains/:id/payment', () => {
  it('rejects a PhotonPay binding without siteId', async () => {
    const res = await call(PUT, 'PUT', { body: { provider: 'PHOTONPAY', accountId: 'pp1', settings: {} } });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'MISSING_FIELD', field: 'siteId' });
    expect(h.bindings).toHaveLength(0);
  });

  it('rejects a settings key that is not a binding field with 422', async () => {
    const res = await call(PUT, 'PUT', { body: { provider: 'PHOTONPAY', accountId: 'pp1', settings: { siteId: 'S-1', apiBaseUrl: 'https://evil.example' } } });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'UNKNOWN_FIELD', field: 'apiBaseUrl' });
    expect(h.bindings).toHaveLength(0);
  });

  it('binds with siteId and GET shows the binding', async () => {
    const res = await call(PUT, 'PUT', { body: { provider: 'PHOTONPAY', accountId: 'pp1', settings: { siteId: 'S-1' } } });
    expect(res.status).toBe(200);
    expect(h.bindings).toEqual([{ domainId: 'd1', provider: 'PHOTONPAY', accountId: 'pp1', settings: { siteId: 'S-1' } }]);

    const get = await call(GET, 'GET');
    expect(get.status).toBe(200);
    const body = (await get.json()) as any;
    const row = body.providers.find((p: any) => p.provider === 'PHOTONPAY');
    expect(row.binding).toEqual({ accountId: 'pp1', accountName: 'PHOTONPAY pp1', accountActive: true, settings: { siteId: 'S-1' } });
    expect(row.bindingFields).toEqual([{ key: 'siteId', label: 'Site ID', hint: 'Payments > Site Management' }]);
  });

  it('lists only active accounts with the legacy siteId as prefill and no secrets', async () => {
    const res = await call(GET, 'GET');
    const body = (await res.json()) as any;
    const row = body.providers.find((p: any) => p.provider === 'PHOTONPAY');
    expect(row.binding).toBeNull();
    expect(row.accounts).toEqual([{ id: 'pp1', name: 'PHOTONPAY pp1', isActive: true, prefill: { siteId: 'legacy-site' } }]);
    expect(JSON.stringify(body)).not.toContain('secret');
  });

  it('keeps an inactive bound account selectable so the current state is visible', async () => {
    h.bindings = [{ domainId: 'd1', provider: 'PHOTONPAY', accountId: 'pp2', settings: { siteId: 'S-2' } }];
    const body = (await (await call(GET, 'GET')).json()) as any;
    const row = body.providers.find((p: any) => p.provider === 'PHOTONPAY');
    expect(row.binding.accountActive).toBe(false);
    expect(row.accounts.map((a: any) => [a.id, a.isActive])).toEqual([['pp1', true], ['pp2', false]]);
  });

  it('unbinds with accountId null', async () => {
    h.bindings = [{ domainId: 'd1', provider: 'PHOTONPAY', accountId: 'pp1', settings: { siteId: 'S-1' } }];
    const res = await call(PUT, 'PUT', { body: { provider: 'PHOTONPAY', accountId: null } });
    expect(res.status).toBe(200);
    expect(h.bindings).toHaveLength(0);
    const row = ((await res.json()) as any).providers.find((p: any) => p.provider === 'PHOTONPAY');
    expect(row.binding).toBeNull();
  });

  it('maps binding errors to 422 with the code', async () => {
    const inactive = await call(PUT, 'PUT', { body: { provider: 'PHOTONPAY', accountId: 'pp2', settings: { siteId: 'x' } } });
    expect(inactive.status).toBe(422);
    expect(await inactive.json()).toEqual({ error: 'ACCOUNT_INACTIVE' });
    const missing = await call(PUT, 'PUT', { body: { provider: 'PHOTONPAY', accountId: 'nope', settings: { siteId: 'x' } } });
    expect(missing.status).toBe(422);
    expect(await missing.json()).toEqual({ error: 'ACCOUNT_NOT_FOUND' });
  });

  it('rejects unknown providers and malformed settings with 400', async () => {
    expect((await call(PUT, 'PUT', { body: { provider: 'NOPE', accountId: 'pp1' } })).status).toBe(400);
    expect((await call(PUT, 'PUT', { body: { provider: 'PHOTONPAY', accountId: 'pp1', settings: { siteId: 5 } } })).status).toBe(400);
    expect((await call(PUT, 'PUT', { body: { provider: 'PHOTONPAY', accountId: 7 } })).status).toBe(400);
  });

  it('returns 404 for an unknown domain', async () => {
    expect((await call(GET, 'GET', { id: 'missing' })).status).toBe(404);
    const res = await call(PUT, 'PUT', { id: 'missing', body: { provider: 'PHOTONPAY', accountId: null } });
    expect(res.status).toBe(404);
  });

  it('lets SETTINGS_DOMAINS read but not write without SETTINGS_PAYMENT', async () => {
    h.denied.add('SETTINGS_PAYMENT');
    expect((await call(GET, 'GET')).status).toBe(200);
    const res = await call(PUT, 'PUT', { body: { provider: 'PHOTONPAY', accountId: 'pp1', settings: { siteId: 'S-1' } } });
    expect(res.status).toBe(403);
    expect(h.bindings).toHaveLength(0);
  });

  it('requires SETTINGS_DOMAINS to read', async () => {
    h.denied.add('SETTINGS_DOMAINS');
    expect((await call(GET, 'GET')).status).toBe(403);
  });
});
