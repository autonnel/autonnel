import { describe, it, expect, vi } from 'vitest';
import { PrismaAdCountryMetricRepository, PrismaAdHourlyMetricRepository } from './breakdown-metric.repository';

function fakeDelegate() {
  const order: string[] = [];
  return {
    order,
    deleteMany: vi.fn(async () => {
      order.push('delete');
      return { count: 3 };
    }),
    createMany: vi.fn(async () => {
      order.push('create');
      return { count: 0 };
    }),
  };
}

describe('PrismaAdHourlyMetricRepository.replaceWindow', () => {
  const from = new Date('2026-11-20T00:00:00.000Z');
  const to = new Date('2026-11-22T00:00:00.000Z');
  const row = {
    creativeId: 'a1',
    hourStart: new Date('2026-11-20T05:00:00.000Z'),
    currency: 'USD',
    spendMinor: 120,
    impressions: 10,
    clicks: 2,
    linkClicks: null,
  };

  it("deletes the connection's rows in range then inserts", async () => {
    const d = fakeDelegate();
    let n = 0;
    const repo = new PrismaAdHourlyMetricRepository(d as never, () => `id-${++n}`);
    const written = await repo.replaceWindow({ connectionId: 'c1', from, to, rows: [row, { ...row, creativeId: 'a2' }] });
    expect(written).toBe(2);
    expect(d.deleteMany).toHaveBeenCalledWith({
      where: { creative: { connectionId: 'c1' }, hourStart: { gte: from, lt: to } },
    });
    const data = (d.createMany.mock.calls[0] as any)[0].data;
    expect(data).toHaveLength(2);
    expect(data[0]).toMatchObject({ ...row, id: 'id-1' });
    expect(data[1].id).toBe('id-2');
    expect(data[0].syncedAt).toBeInstanceOf(Date);
    expect(d.order).toEqual(['delete', 'create']);
  });

  it('with no rows only deletes', async () => {
    const d = fakeDelegate();
    const repo = new PrismaAdHourlyMetricRepository(d as never, () => 'x');
    expect(await repo.replaceWindow({ connectionId: 'c1', from, to, rows: [] })).toBe(0);
    expect(d.deleteMany).toHaveBeenCalledTimes(1);
    expect(d.createMany).not.toHaveBeenCalled();
  });

  it('runs both operations in one batch transaction when provided', async () => {
    const d = fakeDelegate();
    const transaction = vi.fn(async (ops: any[]) => Promise.all(ops));
    const repo = new PrismaAdHourlyMetricRepository(d as never, () => 'x', transaction);
    await repo.replaceWindow({ connectionId: 'c1', from, to, rows: [row] });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(transaction.mock.calls[0][0]).toHaveLength(2);
  });
});

describe('PrismaAdCountryMetricRepository.replaceWindow', () => {
  const row = {
    creativeId: 'a1',
    date: '2026-11-20',
    country: 'US',
    currency: 'USD',
    spendMinor: 500,
    impressions: 100,
    clicks: 9,
    linkClicks: 7,
  };

  it("deletes the connection's rows in range then inserts", async () => {
    const d = fakeDelegate();
    const repo = new PrismaAdCountryMetricRepository(d as never, () => 'id-1');
    const written = await repo.replaceWindow({ connectionId: 'c1', start: '2026-11-18', end: '2026-11-20', rows: [row] });
    expect(written).toBe(1);
    expect(d.deleteMany).toHaveBeenCalledWith({
      where: {
        creative: { connectionId: 'c1' },
        date: { gte: new Date('2026-11-18T00:00:00.000Z'), lte: new Date('2026-11-20T00:00:00.000Z') },
      },
    });
    const data = (d.createMany.mock.calls[0] as any)[0].data;
    expect(data[0]).toMatchObject({ id: 'id-1', country: 'US', date: new Date('2026-11-20T00:00:00.000Z') });
    expect(data[0].syncedAt).toBeInstanceOf(Date);
    expect(d.order).toEqual(['delete', 'create']);
  });

  it('with no rows only deletes', async () => {
    const d = fakeDelegate();
    const repo = new PrismaAdCountryMetricRepository(d as never, () => 'x');
    expect(await repo.replaceWindow({ connectionId: 'c1', start: '2026-11-18', end: '2026-11-20', rows: [] })).toBe(0);
    expect(d.createMany).not.toHaveBeenCalled();
  });
});
