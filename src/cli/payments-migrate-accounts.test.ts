import { describe, it, expect, vi, beforeEach } from 'vitest';

// Audit rows are covered by the *.audit tests; here they would only hit the dummy test database.
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: () => undefined,
}));

const { state } = vi.hoisted(() => ({
  state: {
    accounts: [] as { id: string; name: string; provider: string; credentials: string; settings: unknown; isActive: boolean }[],
    intents: [] as { id: string; provider: string; accountId: string | null }[],
    bindings: [] as unknown[],
    doc: { providers: {} } as { providers: Record<string, unknown> },
  },
}));

vi.mock('@/lib/db', () => ({ getBasePrisma: () => ({ configEntry: { findMany: async () => [{ tenantId: 't1' }] } }) }));
vi.mock('@/lib/tenant/context', () => ({ runWithTenant: (_t: string, fn: () => unknown) => fn() }));
vi.mock('@/lib/config/payment', () => ({ PAYMENT_KV_KEY: 'payment.config', getPaymentConfigDoc: async () => state.doc }));
vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({
    paymentAccount: {
      findMany: async () => state.accounts,
      findFirst: async ({ where }: { where: { id: string } }) => state.accounts.find((a) => a.id === where.id) ?? null,
      create: async ({ data }: { data: (typeof state.accounts)[number] }) => {
        state.accounts.push(data);
        return { ...data, bindings: [], createdAt: new Date(), updatedAt: new Date() };
      },
    },
    paymentIntent: {
      updateMany: async ({ where, data }: { where: { provider: string }; data: { accountId: string } }) => {
        const hit = state.intents.filter((i) => i.provider === where.provider && i.accountId === null);
        hit.forEach((i) => (i.accountId = data.accountId));
        return { count: hit.length };
      },
    },
  }),
}));

import { runPaymentsMigrateAccounts } from './payments-migrate-accounts';

const entry = (id: string, provider: string, name: string, credentials: string) => ({
  id, provider, name, credentials, settings: { siteId: 'S1' }, isActive: true, createdAt: '', updatedAt: '',
});

describe('runPaymentsMigrateAccounts', () => {
  beforeEach(() => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    state.accounts = [];
    state.bindings = [];
    state.intents = [
      { id: 'i1', provider: 'PAYPAL', accountId: null },
      { id: 'i2', provider: 'PHOTONPAY', accountId: null },
    ];
    state.doc = {
      providers: {
        PAYPAL: entry('pc_a', 'PAYPAL', 'Main', 'enc-a'),
        PHOTONPAY: entry('pc_b', 'PHOTONPAY', 'Main', 'enc-b'),
      },
    };
  });

  it('creates accounts, copies credentials as stored, links intents, binds nothing, and is idempotent', async () => {
    expect(await runPaymentsMigrateAccounts()).toEqual({ accountsCreated: 2, intentsBackfilled: 2 });
    expect(state.accounts.map((a) => [a.id, a.name, a.credentials])).toEqual([
      ['pc_a', 'Main', 'enc-a'],
      ['pc_b', 'Main (PHOTONPAY)', 'enc-b'],
    ]);
    expect(state.intents.map((i) => i.accountId)).toEqual(['pc_a', 'pc_b']);
    expect(state.bindings).toHaveLength(0);
    expect(await runPaymentsMigrateAccounts()).toEqual({ accountsCreated: 0, intentsBackfilled: 0 });
  });
});
