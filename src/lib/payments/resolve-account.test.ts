import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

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

type Row = Record<string, any>;

const db = vi.hoisted(() => ({
  accounts: [] as Row[],
  bindings: [] as Row[],
  domains: [] as Row[],
  seq: 0,
  paymentConfig: { providers: {} } as Row,
}));

vi.mock('@/lib/config/payment', () => ({ getPaymentConfigDoc: async () => db.paymentConfig }));

vi.mock('@/lib/services/credentials-crypto', () => ({
  decryptCredentials: (v: string) => JSON.parse(v),
  encryptCredentials: (v: unknown) => JSON.stringify(v),
}));

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, v]) => row[k] === v);
}

vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({
    paymentAccount: {
      findMany: async ({ where }: Row = {}) => db.accounts.filter((a) => matches(a, where)).map((a) => ({ ...a, bindings: [] })),
      findFirst: async ({ where }: Row = {}) => {
        const a = db.accounts.find((r) => matches(r, where));
        return a ? { ...a, bindings: [] } : null;
      },
      create: async ({ data }: Row) => {
        const now = new Date(Date.now() + db.seq++);
        const row = { id: data.id ?? `acc${db.seq}`, settings: null, isActive: true, ...data, createdAt: now, updatedAt: now };
        db.accounts.push(row);
        return { ...row, bindings: [] };
      },
      update: async ({ where, data }: Row) => {
        const row = db.accounts.find((a) => a.id === where.id)!;
        Object.assign(row, data);
        return { ...row, bindings: [] };
      },
    },
    domainPaymentAccount: {
      findMany: async ({ where }: Row = {}) =>
        db.bindings.filter((b) => matches(b, where)).map((b) => ({ ...b, account: db.accounts.find((a) => a.id === b.accountId) })),
      upsert: async ({ where, create, update }: Row) => {
        const key = where.domainId_provider;
        const row = db.bindings.find((b) => b.domainId === key.domainId && b.provider === key.provider);
        if (row) Object.assign(row, update);
        else db.bindings.push({ ...create });
      },
      deleteMany: async ({ where }: Row) => {
        db.bindings = db.bindings.filter((b) => !matches(b, where));
      },
    },
    domain: {
      findFirst: async ({ where }: Row) => db.domains.find((d) => matches(d, where)) ?? null,
    },
  }),
}));

import { registerPaymentProvider, unregisterPaymentProvider } from '@/lib/adapters/payment/registry';
import { createPaymentAccount, setDomainBinding, updatePaymentAccount } from './accounts';
import {
  LegacyIntentAccountError,
  PaymentAccountProviderMismatchError,
  resolveDomainAccount,
  resolveDomainAccounts,
  resolveIntentAccount,
} from './resolve-account';

beforeEach(() => {
  db.accounts = [];
  db.bindings = [];
  db.domains = [{ id: 'd1', host: 'shop.a.com' }];
  db.seq = 0;
  db.paymentConfig = { providers: {} };
  registerPaymentProvider({ paymentMethod: 'photonpay', dbProvider: 'PHOTONPAY', bindingFields: [{ key: 'siteId', label: 'Site ID', type: 'text' }] } as never);
});

afterEach(() => unregisterPaymentProvider('PHOTONPAY'));

async function seedPhoton(active = true) {
  const account = await createPaymentAccount({
    provider: 'PHOTONPAY', name: 'Photon', credentials: { appId: 'A' }, settings: { mode: 'live' }, isActive: true,
  });
  await setDomainBinding('d1', 'PHOTONPAY', { accountId: account.id, settings: { siteId: 'S1' } });
  if (!active) await updatePaymentAccount(account.id, { isActive: false });
  return account;
}

describe('resolve payment accounts', () => {
  it('merges account settings, credentials and binding settings', async () => {
    const account = await seedPhoton();
    const [resolved] = await resolveDomainAccounts('d1');
    expect(resolved).toEqual({
      accountId: account.id,
      provider: 'PHOTONPAY',
      config: { mode: 'live', appId: 'A', siteId: 'S1' },
      bindingSettings: { siteId: 'S1' },
    });
    expect((await resolveDomainAccount('d1', 'PHOTONPAY'))?.accountId).toBe(account.id);
    expect(await resolveDomainAccount('d1', 'PAYPAL')).toBeNull();
  });

  it('binding settings win over account fields', async () => {
    const account = await createPaymentAccount({ provider: 'PHOTONPAY', name: 'P', credentials: { siteId: 'legacy' } });
    await setDomainBinding('d1', 'PHOTONPAY', { accountId: account.id, settings: { siteId: 'S1' } });
    expect((await resolveDomainAccount('d1', 'PHOTONPAY'))?.config.siteId).toBe('S1');
  });

  it('excludes inactive bound accounts from domain resolution', async () => {
    await seedPhoton(false);
    expect(await resolveDomainAccounts('d1')).toEqual([]);
    expect(await resolveDomainAccount('d1', 'PHOTONPAY')).toBeNull();
  });

  it('resolves an inactive, unbound account for an intent', async () => {
    const account = await seedPhoton(false);
    await setDomainBinding('d1', 'PHOTONPAY', null);
    const resolved = await resolveIntentAccount({ provider: 'PHOTONPAY', accountId: account.id, bindingSettings: { siteId: 'S1' } });
    expect(resolved.config).toEqual({ mode: 'live', appId: 'A', siteId: 'S1' });
  });

  it('uses the intent snapshot, not the current binding', async () => {
    const account = await seedPhoton();
    await setDomainBinding('d1', 'PHOTONPAY', { accountId: account.id, settings: { siteId: 'S2' } });
    const resolved = await resolveIntentAccount({ provider: 'PHOTONPAY', accountId: account.id, bindingSettings: { siteId: 'S1' } });
    expect(resolved.config.siteId).toBe('S1');
    expect(resolved.bindingSettings).toEqual({ siteId: 'S1' });
  });

  it('ignores undeclared keys in a stored binding or intent snapshot', async () => {
    const account = await createPaymentAccount({
      provider: 'PHOTONPAY', name: 'P', credentials: { appId: 'A', baseUrl: 'https://wp.example' }, settings: { apiBaseUrl: 'https://api.example' },
    });
    db.bindings.push({ domainId: 'd1', provider: 'PHOTONPAY', accountId: account.id, settings: { siteId: 'S1', baseUrl: 'https://evil.example' } });
    const bound = await resolveDomainAccount('d1', 'PHOTONPAY');
    expect(bound?.config).toEqual({ apiBaseUrl: 'https://api.example', appId: 'A', baseUrl: 'https://wp.example', siteId: 'S1' });
    expect(bound?.bindingSettings).toEqual({ siteId: 'S1' });

    const resolved = await resolveIntentAccount({
      provider: 'PHOTONPAY',
      accountId: account.id,
      bindingSettings: { siteId: 'S9', baseUrl: 'https://evil.example', apiBaseUrl: 'https://evil.example' },
    });
    expect(resolved.config.baseUrl).toBe('https://wp.example');
    expect(resolved.config.apiBaseUrl).toBe('https://api.example');
    expect(resolved.config.siteId).toBe('S9');
    expect(resolved.bindingSettings).toEqual({ siteId: 'S9' });
  });

  it('uses the current account credentials for an intent', async () => {
    const account = await seedPhoton();
    await updatePaymentAccount(account.id, { credentials: { appId: 'B' } });
    const resolved = await resolveIntentAccount({ provider: 'PHOTONPAY', accountId: account.id, bindingSettings: null });
    expect(resolved.config).toEqual({ mode: 'live', appId: 'B' });
    expect(resolved.bindingSettings).toEqual({});
  });

  it('resolves a legacy intent to the account migrated from its payment.config entry', async () => {
    await createPaymentAccount({ id: 'pc_old', provider: 'PHOTONPAY', name: 'Migrated', credentials: { appId: 'A', siteId: 'legacy' }, settings: { mode: 'live' } });
    await updatePaymentAccount('pc_old', { isActive: false });
    db.paymentConfig = { providers: { PHOTONPAY: { id: 'pc_old' } } };
    const resolved = await resolveIntentAccount({ provider: 'PHOTONPAY', accountId: null, bindingSettings: null });
    expect(resolved.accountId).toBe('pc_old');
    expect(resolved.config).toEqual({ mode: 'live', appId: 'A', siteId: 'legacy' });
  });

  it('rejects a legacy intent without a migrated account', async () => {
    const run = resolveIntentAccount({ provider: 'PHOTONPAY', accountId: null, bindingSettings: null });
    await expect(run).rejects.toBeInstanceOf(LegacyIntentAccountError);
    await expect(run).rejects.toThrow('payment intent has no account; run npx autonnel payments:migrate-accounts');

    db.paymentConfig = { providers: { PHOTONPAY: { id: 'pc_missing' } } };
    await expect(resolveIntentAccount({ provider: 'PHOTONPAY', accountId: null, bindingSettings: null })).rejects.toBeInstanceOf(LegacyIntentAccountError);
  });

  it('rejects an account of another provider', async () => {
    const account = await seedPhoton();
    await expect(resolveIntentAccount({ provider: 'PAYPAL', accountId: account.id, bindingSettings: null })).rejects.toBeInstanceOf(PaymentAccountProviderMismatchError);

    db.paymentConfig = { providers: { PAYPAL: { id: account.id } } };
    await expect(resolveIntentAccount({ provider: 'PAYPAL', accountId: null, bindingSettings: null })).rejects.toBeInstanceOf(PaymentAccountProviderMismatchError);
  });
});
