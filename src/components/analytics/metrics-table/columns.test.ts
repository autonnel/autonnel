import { describe, expect, it } from 'vitest';
import { emptyFunnelMetrics, type MetricsRowData } from '@/lib/analytics/funnel-metrics';
import { buildColumns, formatMinor, methodValue, presentKeys, type ColumnContext, type GroupId } from './columns';

function row(over: Partial<MetricsRowData>): MetricsRowData {
  return { ...emptyFunnelMetrics(), ...over };
}

const sample = row({
  lp1: 200, lp2: 80, lp2Base: 200, pcBase: 80, checkout: 40, prodSel: 12,
  uclick: 20, uclickByMethod: { paypal_express: 12, stripe: 5 },
  orders: 10, orderCountries: { US: 7, ZZ: 3 },
  paid: 8, paidByMethod: { paypal_express: 6, stripe: 2 },
  paidCountries: { US: { paypal_express: 5, stripe: 2 }, CA: { paypal_express: 1 } },
  upsellSales: 3, upsellByIndex: { '1': 3, '2': 1 },
  revenue: 45_000, spend: 30_000, impressions: 10_000, linkClicks: 250, users: 210,
});

function ctx(mode: 'page' | 'ad', open: GroupId[] = []): ColumnContext {
  const { methods, upsells } = presentKeys([sample]);
  return { mode, currency: 'USD', open: new Set(open), methods, upsells };
}

function valueOf(id: string, c: ColumnContext, d = sample) {
  const col = buildColumns(c).find((x) => x.id === id);
  if (!col) throw new Error(`no column ${id}`);
  return col.value(d);
}

describe('metrics columns', () => {
  it('fills an Other method so expanded columns add up', () => {
    expect(methodValue(20, { a: 12, b: 5 }, 'other')).toBe(3);
    expect(methodValue(5, { a: 6 }, 'other')).toBe(0);
    expect(presentKeys([sample]).methods).toEqual(['paypal_express', 'stripe', 'other']);
    expect(presentKeys([sample]).upsells).toEqual(['1', '2']);
  });

  it('computes funnel ratios', () => {
    const c = ctx('page');
    expect(valueOf('lp2', c)).toEqual({ text: '80', sub: '40.0%' });
    expect(valueOf('checkout', c)).toEqual({ text: '40', sub: '50.0%' });
    expect(valueOf('uclick', c)).toEqual({ text: '20', sub: '50.0%' });
    expect(valueOf('rate', c)).toEqual({ text: '40.0%', flag: false });
  });

  it('shows a dash for LP2 when no funnel has a second landing page', () => {
    expect(valueOf('lp2', ctx('page'), row({ lp1: 5 }))).toEqual({ text: '-', sub: '-' });
  });

  it('flags a success rate above 100%', () => {
    expect(valueOf('rate', ctx('page'), row({ paid: 3, uclick: 2 }))).toEqual({ text: '150.0%', flag: true });
  });

  it('breaks paid sales down by buyer country and method', () => {
    const c = ctx('page', ['paid']);
    expect(valueOf('paid', c).countries?.lines.map((l) => [l.code, l.count])).toEqual([['US', 7], ['CA', 1]]);
    expect(valueOf('paid:paypal_express', c).countries?.lines.map((l) => [l.code, l.count])).toEqual([['US', 5], ['CA', 1]]);
    expect(valueOf('orders', c).countries?.lines.map((l) => l.name)).toEqual(['United States', 'Unknown']);
  });

  it('adds method and upsell columns only when expanded', () => {
    const closed = buildColumns(ctx('page')).map((c) => c.id);
    expect(closed).not.toContain('uclick:stripe');
    const opened = buildColumns(ctx('page', ['uclick', 'upsell', 'rate'])).map((c) => c.id);
    expect(opened).toEqual(expect.arrayContaining(['uclick:stripe', 'uclick:other', 'upsell:1', 'upsell:2', 'rate:stripe']));
  });

  it('has ad platform and money columns only in ad mode', () => {
    expect(buildColumns(ctx('page')).some((c) => c.band === 'platform')).toBe(false);
    const c = ctx('ad');
    expect(valueOf('cpm', c).text).toBe('$30.00');
    expect(valueOf('ctr', c).text).toBe('2.5%');
    expect(valueOf('cpc', c).text).toBe('$1.20');
    expect(valueOf('lp1PerClick', c).text).toBe('80.0%');
    expect(valueOf('aov', c).text).toBe('$56.25');
    expect(valueOf('cpa', c).text).toBe('$37.50');
    expect(valueOf('roas', c).text).toBe('1.50');
    expect(valueOf('spend', c, row({})).text).toBe('-');
  });

  it('formats minor units by currency exponent', () => {
    expect(formatMinor(12345, 'USD')).toBe('$123.45');
    expect(formatMinor(12345, 'JPY')).toBe('¥12,345');
  });
});
