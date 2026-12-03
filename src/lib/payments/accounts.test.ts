import { describe, it, expect, vi, beforeEach } from 'vitest';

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
  intents: [] as Row[],
  domains: [] as Row[],
  seq: 0,
}));

vi.mock('@/lib/services/credentials-crypto', () => ({
  decryptCredentials: (v: string) => JSON.parse(v),
  encryptCredentials: (v: unknown) => JSON.stringify(v),
}));

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v && typeof v === 'object' && 'in' in v) return (v.in as unknown[]).includes(row[k]);
    return row[k] === v;
  });
}

function withRelations(account: Row): Row {
  const bindings = db.bindings
    .filter((b) => b.accountId === account.id)
    .map((b) => ({ ...b, domain: db.domains.find((d) => d.id === b.domainId) }));
  return { ...account, bindings };
}

function bindingWithAccount(b: Row): Row {
  return { ...b, account: db.accounts.find((a) => a.id === b.accountId) };
}

vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({
    paymentAccount: {
      findMany: async ({ where }: Row = {}) => db.accounts.filter((a) => matches(a, where)).map(withRelations),
      findFirst: async ({ where }: Row = {}) => {
        const a = db.accounts.find((r) => matches(r, where));
        return a ? withRelations(a) : null;
      },
      create: async ({ data }: Row) => {
        if (db.accounts.some((a) => a.name === data.name)) throw Object.assign(new Error('Unique constraint'), { code: 'P2002' });
        const now = new Date(Date.now() + db.seq++);
        const row = { id: data.id ?? `acc${db.seq}`, settings: null, isActive: true, ...data, createdAt: now, updatedAt: now };
        db.accounts.push(row);
        return withRelations(row);
      },
      update: async ({ where, data }: Row) => {
        const row = db.accounts.find((a) => a.id === where.id);
        if (!row) throw new Error('not found');
        Object.assign(row, data, { updatedAt: new Date() });
        return withRelations(row);
      },
      delete: async ({ where }: Row) => {
        db.accounts = db.accounts.filter((a) => a.id !== where.id);
      },
    },
    domainPaymentAccount: {
      findMany: async ({ where }: Row = {}) => db.bindings.filter((b) => matches(b, where)).map(bindingWithAccount),
      count: async ({ where }: Row = {}) => db.bindings.filter((b) => matches(b, where)).length,
      deleteMany: async ({ where }: Row) => {
        db.bindings = db.bindings.filter((b) => !matches(b, where));
      },
      upsert: async ({ where, create, update }: Row) => {
        const key = where.domainId_provider;
        const row = db.bindings.find((b) => b.domainId === key.domainId && b.provider === key.provider);
        if (row) Object.assign(row, update);
        else db.bindings.push({ id: `b${db.seq++}`, ...create });
      },
    },
    domain: {
      findFirst: async ({ where }: Row) => db.domains.find((d) => matches(d, where)) ?? null,
    },
    paymentIntent: {
      count: async ({ where }: Row = {}) => db.intents.filter((i) => matches(i, where)).length,
    },
  }),
}));

import {
  createPaymentAccount,
  deletePaymentAccount,
  getPaymentAccount,
  getPaymentAccountCredentials,
  listDomainBindings,
  listPaymentAccounts,
  PaymentAccountInUseError,
  PaymentAccountNameTakenError,
  PaymentBindingError,
  setDomainBinding,
  updatePaymentAccount,
} from './accounts';
import { registerPaymentProvider, unregisterPaymentProvider } from '@/lib/adapters/payment/registry';

beforeEach(() => {
  db.accounts = [];
  db.bindings = [];
  db.intents = [];
  db.domains = [{ id: 'd1', host: 'shop.a.com' }];
  db.seq = 0;
});

async function seed() {
  const a1 = await createPaymentAccount({ provider: 'PAYPAL', name: 'Main', credentials: { clientId: 'c1', clientSecret: 's1' } });
  const a2 = await createPaymentAccount({ provider: 'PAYPAL', name: 'Backup', credentials: { clientId: 'c2', clientSecret: 's2' }, settings: { mode: 'sandbox' } });
  return { a1, a2 };
}

describe('payment accounts', () => {
  it('creates accounts without exposing credentials', async () => {
    const { a1, a2 } = await seed();
    expect(a1).toMatchObject({ provider: 'PAYPAL', name: 'Main', isActive: true, settings: {}, boundDomains: [] });
    expect(a1).not.toHaveProperty('credentials');
    expect(a2.settings).toEqual({ mode: 'sandbox' });
    expect(await getPaymentAccountCredentials(a1.id)).toEqual({ clientId: 'c1', clientSecret: 's1' });
    expect(await getPaymentAccountCredentials('missing')).toBeNull();
    expect(await getPaymentAccount('missing')).toBeNull();
  });

  it('rejects a duplicate name', async () => {
    await seed();
    await expect(createPaymentAccount({ provider: 'PAYPAL', name: 'Main', credentials: {} })).rejects.toBeInstanceOf(PaymentAccountNameTakenError);
  });

  it('keeps masked or empty credential values on update', async () => {
    const { a1 } = await seed();
    await updatePaymentAccount(a1.id, { credentials: { clientSecret: '****', clientId: 'new' } });
    expect(await getPaymentAccountCredentials(a1.id)).toEqual({ clientId: 'new', clientSecret: 's1' });
    await updatePaymentAccount(a1.id, { credentials: { clientSecret: '', clientId: 'new' }, name: 'Renamed', isActive: false });
    expect(await getPaymentAccountCredentials(a1.id)).toEqual({ clientId: 'new', clientSecret: 's1' });
    expect(await getPaymentAccount(a1.id)).toMatchObject({ name: 'Renamed', isActive: false });
  });

  it('replaces a domain binding for the same provider', async () => {
    const { a1, a2 } = await seed();
    await setDomainBinding('d1', 'PAYPAL', { accountId: a1.id });
    await setDomainBinding('d1', 'PAYPAL', { accountId: a2.id, settings: { brandName: 'A' } }, () => ['brandName']);
    expect(db.bindings).toHaveLength(1);
    expect(db.bindings[0].accountId).toBe(a2.id);
    expect(await listDomainBindings('d1')).toEqual([
      { provider: 'PAYPAL', accountId: a2.id, accountName: 'Backup', accountActive: true, settings: { brandName: 'A' } },
    ]);
    const list = await listPaymentAccounts('PAYPAL');
    expect(list[1].boundDomains).toEqual([{ id: 'd1', host: 'shop.a.com' }]);
    expect(list[0].boundDomains).toEqual([]);
    await setDomainBinding('d1', 'PAYPAL', null);
    expect(db.bindings).toHaveLength(0);
  });

  it('validates the bound account', async () => {
    const { a1 } = await seed();
    const pp = await createPaymentAccount({ provider: 'PHOTONPAY', name: 'Photon', credentials: {} });
    await expect(setDomainBinding('d1', 'PAYPAL', { accountId: pp.id })).rejects.toMatchObject({ code: 'PROVIDER_MISMATCH' });
    await expect(setDomainBinding('d1', 'PAYPAL', { accountId: 'missing' })).rejects.toMatchObject({ code: 'ACCOUNT_NOT_FOUND' });
    await expect(setDomainBinding('other', 'PAYPAL', { accountId: a1.id })).rejects.toMatchObject({ code: 'DOMAIN_NOT_FOUND' });
    await updatePaymentAccount(a1.id, { isActive: false });
    const err = await setDomainBinding('d1', 'PAYPAL', { accountId: a1.id }).catch((e) => e);
    expect(err).toBeInstanceOf(PaymentBindingError);
    expect(err.code).toBe('ACCOUNT_INACTIVE');
  });

  it('requires the provider binding fields', async () => {
    const { a1 } = await seed();
    const fields = () => ['merchantId'];
    await expect(setDomainBinding('d1', 'PAYPAL', { accountId: a1.id, settings: { merchantId: ' ' } }, fields)).rejects.toMatchObject({
      code: 'MISSING_FIELD',
      field: 'merchantId',
    });
    await setDomainBinding('d1', 'PAYPAL', { accountId: a1.id, settings: { merchantId: 'm1' } }, fields);
    expect(db.bindings[0].settings).toEqual({ merchantId: 'm1' });
  });

  it('rejects settings keys that are not binding fields', async () => {
    const { a1 } = await seed();
    const err = await setDomainBinding('d1', 'PAYPAL', { accountId: a1.id, settings: { baseUrl: 'https://evil.example' } }).catch((e) => e);
    expect(err).toBeInstanceOf(PaymentBindingError);
    expect(err).toMatchObject({ code: 'UNKNOWN_FIELD', field: 'baseUrl' });
    const withField = await setDomainBinding('d1', 'PAYPAL', { accountId: a1.id, settings: { siteId: 'S1', appSecret: 'x' } }, () => ['siteId']).catch((e) => e);
    expect(withField).toMatchObject({ code: 'UNKNOWN_FIELD', field: 'appSecret' });
    expect(db.bindings).toHaveLength(0);
  });

  it('requires the registered binding fields by default', async () => {
    const reg = { paymentMethod: 'photonpay', dbProvider: 'PHOTONPAY', bindingFields: [{ key: 'siteId', label: 'Site ID', type: 'text' }] };
    registerPaymentProvider(reg as never);
    try {
      const account = await createPaymentAccount({ provider: 'PHOTONPAY', name: 'Photon', credentials: { appId: 'A' } });
      await expect(setDomainBinding('d1', 'PHOTONPAY', { accountId: account.id })).rejects.toMatchObject({ code: 'MISSING_FIELD', field: 'siteId' });
      await expect(
        setDomainBinding('d1', 'PHOTONPAY', { accountId: account.id, settings: { siteId: 'S1', proxyUrl: 'http://evil:8080' } }),
      ).rejects.toMatchObject({ code: 'UNKNOWN_FIELD', field: 'proxyUrl' });
      await setDomainBinding('d1', 'PHOTONPAY', { accountId: account.id, settings: { siteId: 'S1' } });
      expect(db.bindings[0].settings).toEqual({ siteId: 'S1' });
    } finally {
      unregisterPaymentProvider('PHOTONPAY');
    }
  });

  it('refuses to delete an account that is bound or referenced', async () => {
    const { a1, a2 } = await seed();
    await setDomainBinding('d1', 'PAYPAL', { accountId: a2.id });
    const bound = await deletePaymentAccount(a2.id).catch((e) => e);
    expect(bound).toBeInstanceOf(PaymentAccountInUseError);
    expect(bound.reason).toBe('bound');

    await setDomainBinding('d1', 'PAYPAL', null);
    db.intents.push({ id: 'pi1', accountId: a2.id });
    await expect(deletePaymentAccount(a2.id)).rejects.toMatchObject({ reason: 'referenced' });

    await deletePaymentAccount(a1.id);
    expect(await getPaymentAccount(a1.id)).toBeNull();
  });
});
