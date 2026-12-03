import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ exec: vi.fn(), write: vi.fn() }));

vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({
    order: { findMany: async () => [{ tenantId: 't1' }, { tenantId: 't2' }] },
    $executeRaw: h.exec,
  }),
}));

vi.mock('@/lib/tenant/context', () => ({ runWithTenant: (_t: string, fn: () => unknown) => fn() }));

import { runOrdersBackfillPaymentProvider, backfillOrderPaymentProviders } from './orders-backfill-payment-provider';

describe('orders:backfill-payment-provider', () => {
  beforeEach(() => {
    h.exec.mockReset();
    h.write.mockReset();
    vi.spyOn(process.stdout, 'write').mockImplementation(h.write);
  });

  it('updates each tenant and reports the counts', async () => {
    h.exec.mockResolvedValueOnce(2).mockResolvedValueOnce(0).mockResolvedValueOnce(0);
    await runOrdersBackfillPaymentProvider([]);
    expect(h.exec).toHaveBeenCalledTimes(3);
    expect(h.write).toHaveBeenCalledWith('tenant t1: orders given a payment provider 2\n');
    expect(h.write).toHaveBeenCalledWith('tenant t2: orders given a payment provider 0\n');
  });

  it('scopes the statement to the tenant and only touches unset orders', async () => {
    h.exec.mockResolvedValue(0);
    await backfillOrderPaymentProviders('t1');
    const [strings, ...values] = h.exec.mock.calls[0];
    const sql = (strings as string[]).join('?');
    expect(values).toEqual(['t1', 't1', 't1', 5000, 't1']);
    expect(sql).toContain('"paymentProvider" IS NULL');
    expect(sql).toContain('DISTINCT ON');
    expect(sql).toContain('"createdAt"');
    expect(sql).toContain('EXISTS');
    expect(sql).toContain('LIMIT');
  });

  it('loops in batches until a batch updates nothing and sums the total', async () => {
    h.exec.mockResolvedValueOnce(5000).mockResolvedValueOnce(3).mockResolvedValueOnce(0);
    await expect(backfillOrderPaymentProviders('t1')).resolves.toBe(5003);
    expect(h.exec).toHaveBeenCalledTimes(3);
  });

  it('stops immediately when the first batch updates nothing', async () => {
    h.exec.mockResolvedValueOnce(0);
    await expect(backfillOrderPaymentProviders('t1')).resolves.toBe(0);
    expect(h.exec).toHaveBeenCalledTimes(1);
  });
});
