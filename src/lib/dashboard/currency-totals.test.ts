import { describe, it, expect } from 'vitest';
import { formatCurrencyAmounts, primaryCurrency, revenueByCurrency, sumByCurrency } from './currency-totals';

const HOUR = 3600_000;
const start = new Date('2026-01-02T00:00:00Z');
const end = new Date(start.getTime() + 24 * HOUR);
const prevStart = new Date(start.getTime() - 24 * HOUR);

function order(currency: string, amountMinor: number, offsetHours: number) {
  return { currency, amountMinor, createdAt: new Date(start.getTime() + offsetHours * HOUR) };
}

function run(orders: ReturnType<typeof order>[]) {
  return revenueByCurrency({ orders, start, end, prevStart, prevEnd: start, bucketCount: 24, bucketMs: HOUR });
}

describe('sumByCurrency', () => {
  it('sums per currency and sorts by amount', () => {
    const totals = sumByCurrency(
      [
        { c: 'usd', a: 10 },
        { c: 'EUR', a: 50 },
        { c: 'USD', a: 5 },
        { c: null, a: 1 },
        { c: 'GBP', a: Number.NaN },
      ],
      (r) => r.c,
      (r) => r.a,
    );
    expect(totals).toEqual([
      { currency: 'EUR', amount: 50 },
      { currency: 'USD', amount: 16 },
    ]);
  });
});

describe('primaryCurrency', () => {
  it('picks the currency with the most orders, then the larger amount', () => {
    expect(primaryCurrency([])).toBeNull();
    expect(primaryCurrency([
      { currency: 'EUR', amountMinor: 100 },
      { currency: 'USD', amountMinor: 5 },
      { currency: 'USD', amountMinor: 5 },
    ])).toBe('USD');
    expect(primaryCurrency([
      { currency: 'EUR', amountMinor: 100 },
      { currency: 'USD', amountMinor: 50 },
    ])).toBe('EUR');
  });
});

describe('revenueByCurrency', () => {
  it('returns zeros with no orders', () => {
    const r = run([]);
    expect(r).toMatchObject({ currency: null, current: 0, previous: 0, others: [] });
    expect(r.sparkline).toHaveLength(24);
  });

  it('keeps every figure in one currency and lists the rest separately', () => {
    const r = run([
      order('USD', 1000, 1),
      order('USD', 2500, 5),
      order('USD', 4000, -3),
      order('EUR', 99900, 2),
      order('GBP', 700, 3),
      order('GBP', 800, -2),
    ]);
    expect(r.currency).toBe('USD');
    expect(r.current).toBe(35);
    expect(r.previous).toBe(40);
    expect(r.sparkline[1]).toBe(10);
    expect(r.sparkline[5]).toBe(25);
    expect(r.sparkline.reduce((s, v) => s + v, 0)).toBe(35);
    expect(r.others).toEqual([
      { currency: 'EUR', amount: 999 },
      { currency: 'GBP', amount: 7 },
    ]);
  });

  it('chooses the headline currency across both windows so the delta compares like with like', () => {
    const r = run([order('EUR', 500, 1), order('USD', 100, -1), order('USD', 100, -2)]);
    expect(r.currency).toBe('USD');
    expect(r.current).toBe(0);
    expect(r.previous).toBe(2);
    expect(r.others).toEqual([{ currency: 'EUR', amount: 5 }]);
  });

  it('counts an order at the window end in the last bucket', () => {
    const r = run([order('USD', 300, 24)]);
    expect(r.current).toBe(3);
    expect(r.sparkline[23]).toBe(3);
  });
});

describe('formatCurrencyAmounts', () => {
  it('joins one formatted amount per currency', () => {
    const fmt = (n: number, c: string) => `${n.toFixed(2)} ${c}`;
    expect(formatCurrencyAmounts([{ currency: 'EUR', amount: 1 }, { currency: 'USD', amount: 2.5 }], fmt))
      .toBe('1.00 EUR · 2.50 USD');
  });
});
