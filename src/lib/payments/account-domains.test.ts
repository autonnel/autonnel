import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({ domain: { findMany: async () => h.rows } }),
}));
vi.mock('@/lib/adapters/payment/providers', () => ({}));
vi.mock('@/lib/adapters/payment/registry', () => ({
  getProviderByDbKey: (key: string) => (['PAYPAL', 'STRIPE'].includes(key) ? { dbProvider: key } : undefined),
}));

import { listAccountDomains } from './account-domains';

const binding = (provider: string, accountId: string, isActive = true, settings: unknown = null) => ({
  provider,
  accountId,
  settings,
  account: { name: `${accountId} name`, isActive },
});

beforeEach(() => {
  h.rows = [];
});

describe('listAccountDomains', () => {
  it('returns every domain with its binding for the provider', async () => {
    h.rows = [
      { id: 'd1', host: 'a.test', paymentBindings: [binding('PAYPAL', 'pp1', true, { siteId: 'S-1', bad: 3 })] },
      { id: 'd2', host: 'b.test', paymentBindings: [] },
    ];
    expect(await listAccountDomains('PAYPAL')).toEqual([
      { id: 'd1', host: 'a.test', binding: { accountId: 'pp1', accountName: 'pp1 name', settings: { siteId: 'S-1' } }, hasOtherActivePayment: false },
      { id: 'd2', host: 'b.test', binding: null, hasOtherActivePayment: false },
    ]);
  });

  it('counts only active accounts of other registered providers as other payment', async () => {
    h.rows = [
      { id: 'd1', host: 'a.test', paymentBindings: [binding('PAYPAL', 'pp1'), binding('STRIPE', 'st1')] },
      { id: 'd2', host: 'b.test', paymentBindings: [binding('PAYPAL', 'pp1'), binding('STRIPE', 'st2', false)] },
      { id: 'd3', host: 'c.test', paymentBindings: [binding('PAYPAL', 'pp1'), binding('REMOVED', 'x1')] },
    ];
    expect((await listAccountDomains('PAYPAL')).map((d) => d.hasOtherActivePayment)).toEqual([true, false, false]);
  });
});
