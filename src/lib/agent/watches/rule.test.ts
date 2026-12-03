import { describe as suite, expect, it } from 'vitest';
import { describe, evaluate, type Cond } from './rule';

const data = {
  m: {
    total: { paid: 3, lp1: 40, revenue: 0 },
    sites: [
      { host: 'a.com', metrics: { paid: 0 } },
      { host: 'b.com', metrics: { paid: 4 } },
    ],
  },
  b: { total: { lp1: 100, zero: 0, label: 'x' } },
  d: { errors: [{ msg: 'Card DECLINED' }, { msg: 'ok' }], last: 'Payment Timeout' },
};

suite('evaluate', () => {
  it('compares numbers and records values', () => {
    const r = evaluate({ cmp: '<', left: { path: 'm.total.paid' }, right: { num: 5 } }, data);
    expect(r.result).toBe(true);
    expect(r.values).toEqual({ 'm.total.paid': 3 });
  });

  it('computes pct_change keyed by its description', () => {
    const cond: Cond = {
      cmp: '<',
      left: { pct_change: [{ path: 'm.total.lp1' }, { path: 'b.total.lp1' }] },
      right: { num: -50 },
    };
    const r = evaluate(cond, data);
    expect(r.result).toBe(true);
    expect(r.values['pct_change(m.total.lp1, b.total.lp1)']).toBe(-60);
    expect(r.values['m.total.lp1']).toBe(40);
  });

  it('pct_change with zero base is null', () => {
    const r = evaluate(
      { cmp: '<', left: { pct_change: [{ path: 'm.total.lp1' }, { path: 'b.total.zero' }] }, right: { num: 0 } },
      data,
    );
    expect(r.result).toBeNull();
    expect(r.values['pct_change(m.total.lp1, b.total.zero)']).toBeNull();
  });

  it('division by zero is null', () => {
    const r = evaluate(
      { cmp: '>', left: { op: '/', args: [{ num: 1 }, { path: 'm.total.revenue' }] }, right: { num: 0 } },
      data,
    );
    expect(r.result).toBeNull();
  });

  it('arithmetic works', () => {
    const r = evaluate(
      { cmp: '==', left: { op: '*', args: [{ path: 'm.total.paid' }, { num: 2 }] }, right: { num: 6 } },
      data,
    );
    expect(r.result).toBe(true);
  });

  it('missing path makes the rule null not false', () => {
    const r = evaluate({ cmp: '>', left: { path: 'm.total.nope' }, right: { num: 1 } }, data);
    expect(r.result).toBeNull();
    expect(r.values['m.total.nope']).toBeNull();
  });

  it('non-numeric operand is null', () => {
    const r = evaluate({ cmp: '>', left: { path: 'b.total.label' }, right: { num: 1 } }, data);
    expect(r.result).toBeNull();
  });

  it('count gives array length and null for non-arrays', () => {
    expect(evaluate({ cmp: '==', left: { count: 'm.sites' }, right: { num: 2 } }, data).result).toBe(true);
    expect(evaluate({ cmp: '==', left: { count: 'm.total' }, right: { num: 2 } }, data).result).toBeNull();
  });

  it('and/or/not follow three-valued logic', () => {
    const t: Cond = { cmp: '>', left: { num: 2 }, right: { num: 1 } };
    const f: Cond = { cmp: '<', left: { num: 2 }, right: { num: 1 } };
    const n: Cond = { cmp: '<', left: { path: 'x.y' }, right: { num: 1 } };
    expect(evaluate({ and: [t, f] }, data).result).toBe(false);
    expect(evaluate({ and: [t, n] }, data).result).toBeNull();
    expect(evaluate({ and: [f, n] }, data).result).toBe(false);
    expect(evaluate({ or: [f, n] }, data).result).toBeNull();
    expect(evaluate({ or: [t, n] }, data).result).toBe(true);
    expect(evaluate({ not: f }, data).result).toBe(true);
    expect(evaluate({ not: n }, data).result).toBeNull();
  });

  it('any over sites with $.metrics.paid', () => {
    const cond: Cond = { any: { path: 'm.sites', where: { cmp: '==', left: { path: '$.metrics.paid' }, right: { num: 0 } } } };
    expect(evaluate(cond, data).result).toBe(true);
    const allCond: Cond = { all: { path: 'm.sites', where: { cmp: '==', left: { path: '$.metrics.paid' }, right: { num: 0 } } } };
    expect(evaluate(allCond, data).result).toBe(false);
  });

  it('any and all over an empty array are null', () => {
    const where: Cond = { cmp: '>', left: { path: '$.x' }, right: { num: 0 } };
    const empty = { m: { list: [] } };
    expect(evaluate({ any: { path: 'm.list', where } }, empty).result).toBeNull();
    expect(evaluate({ all: { path: 'm.list', where } }, empty).result).toBeNull();
    expect(evaluate({ not: { any: { path: 'm.list', where } } }, empty).result).toBeNull();
  });

  it('bare $ refers to the current item', () => {
    const d = { m: { errors: ['Gateway TIMEOUT', 'declined'] } };
    expect(evaluate({ any: { path: 'm.errors', where: { contains: { path: '$', text: 'timeout' } } } }, d).result).toBe(true);
    expect(evaluate({ all: { path: 'm.errors', where: { contains: { path: '$', text: 'timeout' } } } }, d).result).toBe(false);
  });

  it('any over a missing array is null', () => {
    const cond: Cond = { any: { path: 'm.none', where: { cmp: '>', left: { path: '$.x' }, right: { num: 0 } } } };
    expect(evaluate(cond, data).result).toBeNull();
  });

  it('contains is case-insensitive', () => {
    expect(evaluate({ contains: { path: 'd.last', text: 'timeout' } }, data).result).toBe(true);
    expect(evaluate({ contains: { path: 'd.last', text: 'declined' } }, data).result).toBe(false);
    expect(
      evaluate({ any: { path: 'd.errors', where: { contains: { path: '$.msg', text: 'declined' } } } }, data).result,
    ).toBe(true);
    expect(evaluate({ contains: { path: 'm.total.paid', text: '3' } }, data).result).toBeNull();
  });

  it('reads numeric array segments', () => {
    const r = evaluate({ cmp: '==', left: { path: 'm.sites.1.metrics.paid' }, right: { num: 4 } }, data);
    expect(r.result).toBe(true);
  });
});

suite('describe', () => {
  it('describe renders and/or/not', () => {
    const cond: Cond = {
      and: [
        { cmp: '<', left: { path: 'm.total.paid' }, right: { num: 5 } },
        {
          or: [
            { cmp: '<', left: { pct_change: [{ path: 'm.total.lp1' }, { path: 'b.total.lp1' }] }, right: { num: -50 } },
            { not: { contains: { path: 'd.last', text: 'ok' } } },
          ],
        },
      ],
    };
    expect(describe(cond)).toBe(
      'm.total.paid < 5 and (pct_change(m.total.lp1, b.total.lp1) < -50 or not contains(d.last, "ok"))',
    );
  });

  it('renders count, arithmetic, any and all', () => {
    expect(describe({ cmp: '>=', left: { count: 'd.errors' }, right: { op: '+', args: [{ num: 1 }, { num: 2 }] } })).toBe(
      'count(d.errors) >= (1 + 2)',
    );
    expect(
      describe({ any: { path: 'm.sites', where: { cmp: '==', left: { path: '$.metrics.paid' }, right: { num: 0 } } } }),
    ).toBe('any(m.sites: $.metrics.paid == 0)');
    expect(
      describe({ all: { path: 'm.sites', where: { cmp: '>', left: { path: '$.metrics.paid' }, right: { num: 0 } } } }),
    ).toBe('all(m.sites: $.metrics.paid > 0)');
  });
});
