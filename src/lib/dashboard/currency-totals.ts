export interface CurrencyAmount {
  currency: string;
  amount: number;
}

export interface CurrencyOrder {
  currency: string;
  amountMinor: number;
  createdAt: Date;
}

export interface RevenueByCurrency {
  // Currency the headline figure, delta and sparkline are expressed in; null with no paid orders.
  currency: string | null;
  current: number;
  previous: number;
  sparkline: number[];
  // Current-window revenue in every other currency, never converted or added to the headline.
  others: CurrencyAmount[];
}

function normalizeCurrency(code: string | null | undefined): string {
  return (code ?? '').trim().toUpperCase() || 'USD';
}

export function sumByCurrency<T>(
  rows: T[],
  currencyOf: (row: T) => string | null | undefined,
  amountOf: (row: T) => number,
): CurrencyAmount[] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const amount = amountOf(row);
    if (!Number.isFinite(amount)) continue;
    const currency = normalizeCurrency(currencyOf(row));
    totals.set(currency, (totals.get(currency) ?? 0) + amount);
  }
  return [...totals.entries()]
    .map(([currency, amount]) => ({ currency, amount }))
    .sort((a, b) => b.amount - a.amount || a.currency.localeCompare(b.currency));
}

// The headline currency is the one most orders settled in across both windows, so the delta
// compares like with like even when the current window has no sales in it.
export function primaryCurrency(orders: Array<{ currency: string; amountMinor: number }>): string | null {
  const stats = new Map<string, { count: number; amount: number }>();
  for (const o of orders) {
    const currency = normalizeCurrency(o.currency);
    const s = stats.get(currency) ?? { count: 0, amount: 0 };
    s.count += 1;
    s.amount += o.amountMinor;
    stats.set(currency, s);
  }
  let best: string | null = null;
  let bestStats = { count: -1, amount: -1 };
  for (const [currency, s] of [...stats.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (s.count > bestStats.count || (s.count === bestStats.count && s.amount > bestStats.amount)) {
      best = currency;
      bestStats = s;
    }
  }
  return best;
}

export function revenueByCurrency(opts: {
  orders: CurrencyOrder[];
  start: Date;
  end: Date;
  prevStart: Date;
  prevEnd: Date;
  bucketCount: number;
  bucketMs: number;
}): RevenueByCurrency {
  const at = (o: CurrencyOrder) => o.createdAt.getTime();
  const current = opts.orders.filter((o) => at(o) >= opts.start.getTime() && at(o) <= opts.end.getTime());
  const previous = opts.orders.filter((o) => at(o) >= opts.prevStart.getTime() && at(o) < opts.prevEnd.getTime());
  const currency = primaryCurrency([...current, ...previous]);

  const sparkline = new Array<number>(opts.bucketCount).fill(0);
  if (!currency) return { currency, current: 0, previous: 0, sparkline, others: [] };

  const isPrimary = (o: CurrencyOrder) => normalizeCurrency(o.currency) === currency;
  const sum = (rows: CurrencyOrder[]) => rows.filter(isPrimary).reduce((s, o) => s + o.amountMinor, 0) / 100;
  const startMs = opts.start.getTime();
  for (const o of current) {
    if (!isPrimary(o)) continue;
    const idx = Math.min(opts.bucketCount - 1, Math.floor((at(o) - startMs) / opts.bucketMs));
    if (idx >= 0) sparkline[idx] += o.amountMinor / 100;
  }

  const others = sumByCurrency(current.filter((o) => !isPrimary(o)), (o) => o.currency, (o) => o.amountMinor / 100);
  return { currency, current: sum(current), previous: sum(previous), sparkline, others };
}

export function formatCurrencyAmounts(
  amounts: CurrencyAmount[],
  format: (amount: number, currency: string) => string,
  separator = ' · ',
): string {
  return amounts.map((a) => format(a.amount, a.currency)).join(separator);
}
