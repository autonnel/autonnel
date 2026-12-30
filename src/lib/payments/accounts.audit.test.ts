import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuditEntryInput } from '@/lib/audit/types';

const h = vi.hoisted(() => ({
  entries: [] as AuditEntryInput[],
  accounts: new Map<string, any>(),
  bindings: [] as Array<{ domainId: string; provider: string; accountId: string; settings: Record<string, string> }>,
}));
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: (entry: AuditEntryInput) => h.entries.push(entry),
}));
vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({
    paymentAccount: {
      create: async ({ data }: any) => {
        const row = { id: 'acc1', createdAt: new Date(), updatedAt: new Date(), bindings: [], ...data };
        h.accounts.set(row.id, row);
        return row;
      },
      findFirst: async ({ where }: any) => {
        const row = h.accounts.get(where.id);
        return row && Object.keys(where).every((k) => row[k] === where[k]) ? row : null;
      },
      updateMany: async ({ where, data }: any) => {
        const row = h.accounts.get(where.id);
        if (!row || Object.keys(where).some((k) => row[k] !== where[k])) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
      update: async ({ where, data }: any) => {
        const row = { ...h.accounts.get(where.id), ...data };
        h.accounts.set(where.id, row);
        return row;
      },
      delete: async ({ where }: any) => h.accounts.delete(where.id),
    },
    domainPaymentAccount: {
      count: async () => 0,
      findFirst: async ({ where }: any) => {
        const b = h.bindings.find((x) => x.domainId === where.domainId && x.provider === where.provider);
        return b ? { ...b, account: h.accounts.get(b.accountId) } : null;
      },
      deleteMany: async ({ where }: any) => {
        const before = h.bindings.length;
        h.bindings = h.bindings.filter((x) => !(x.domainId === where.domainId && x.provider === where.provider));
        return { count: before - h.bindings.length };
      },
      upsert: async ({ where, create, update }: any) => {
        const key = where.domainId_provider;
        const existing = h.bindings.find((x) => x.domainId === key.domainId && x.provider === key.provider);
        if (existing) Object.assign(existing, update);
        else h.bindings.push(create);
      },
    },
    paymentIntent: { count: async () => 0 },
    domain: {
      findFirst: async ({ where }: any) => (where.id === 'd1' ? { id: 'd1', host: 'shop.com', pages: [{ pageId: 'p1' }] } : null),
    },
  }),
}));

import { createPaymentAccount, getPaymentAccountCredentials, replacePaymentAccountField, updatePaymentAccount, deletePaymentAccount, setDomainBinding } from './accounts';

beforeEach(() => {
  h.entries.length = 0;
  h.accounts.clear();
  h.bindings = [];
});

const anyFields = () => ['siteId'];

describe('payment_account entries', () => {
  it('created, updated with credentials redacted, deleted', async () => {
    await createPaymentAccount({ provider: 'stripe', name: 'Main', credentials: { secretKey: 'sk_live_1', publishableKey: 'pk_1' }, settings: { mode: 'live' } });
    await updatePaymentAccount('acc1', { name: 'Main EU', credentials: { secretKey: 'sk_live_2', publishableKey: '****' }, settings: { mode: 'test' } });
    await updatePaymentAccount('acc1', { credentials: { secretKey: '' } });
    await deletePaymentAccount('acc1');
    expect(h.entries.map((e) => [e.action, e.entityType, e.entityId, e.entityLabel])).toEqual([
      ['payment_account.created', 'payment_account', 'acc1', 'Main'],
      ['payment_account.updated', 'payment_account', 'acc1', 'Main EU'],
      ['payment_account.deleted', 'payment_account', 'acc1', 'Main EU'],
    ]);
    expect(h.entries[1].changes).toEqual([
      { field: 'name', before: 'Main', after: 'Main EU' },
      { field: 'settings.mode', before: 'live', after: 'test' },
      { field: 'credentials.secretKey', before: '[redacted]', after: '[redacted]' },
    ]);
    expect(JSON.stringify(h.entries)).not.toMatch(/sk_live|pk_1/);
  });

  it('compares one field, preserves secrets and only audits successful changes', async () => {
    await createPaymentAccount({ provider: 'ACME', name: 'Main', credentials: { token: 'kept' } });
    h.entries.length = 0;
    const set = (expected: string, value: string) => replacePaymentAccountField('ACME', 'acc1', 'rules', expected, value);
    expect(await replacePaymentAccountField('OTHER', 'acc1', 'rules', '', 'x')).toBe('not_found');
    expect(await set('', 'first')).toBe('updated');
    expect(await set('', 'first')).toBe('unchanged');
    expect(await set('', 'second')).toBe('conflict');
    expect(await getPaymentAccountCredentials('acc1')).toEqual({ token: 'kept', rules: 'first' });
    h.accounts.get('acc1').isActive = false;
    expect(await set('first', 'second')).toBe('not_found');
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0].changes).toEqual([{ field: 'credentials.rules', before: '[redacted]', after: '[redacted]' }]);
    expect(JSON.stringify(h.entries)).not.toMatch(/kept|first|second/);
  });

  it('nothing for a failed update', async () => {
    await expect(updatePaymentAccount('missing', { name: 'x' })).rejects.toThrow();
    expect(h.entries).toEqual([]);
  });

  it('domain binding: bound with the account and site id, unbound, and nothing for a rejected binding', async () => {
    await createPaymentAccount({ provider: 'photonpay', name: 'Photon', credentials: { appSecret: 's' } });
    h.entries.length = 0;
    await setDomainBinding('d1', 'photonpay', { accountId: 'acc1', settings: { siteId: 'S-1' } }, anyFields);
    await expect(setDomainBinding('d1', 'photonpay', { accountId: 'acc1', settings: {} }, anyFields)).rejects.toThrow();
    await setDomainBinding('d1', 'photonpay', null, anyFields);
    await setDomainBinding('d1', 'photonpay', null, anyFields);
    expect(h.entries.map((e) => [e.action, e.entityType, e.entityId, e.entityLabel])).toEqual([
      ['payment_account.bound', 'domain', 'd1', 'shop.com'],
      ['payment_account.unbound', 'domain', 'd1', 'shop.com'],
    ]);
    expect(h.entries[0].changes).toEqual([
      { field: 'payment.photonpay.account', before: null, after: 'Photon' },
      { field: 'payment.photonpay.siteId', before: null, after: 'S-1' },
    ]);
    expect(h.entries[0].context).toEqual({ pageIds: ['p1'] });
    expect(h.entries[1].changes).toEqual([
      { field: 'payment.photonpay.account', before: 'Photon', after: null },
      { field: 'payment.photonpay.siteId', before: 'S-1', after: null },
    ]);
  });
});
