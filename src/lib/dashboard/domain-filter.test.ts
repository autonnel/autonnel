import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ queryRaw: vi.fn() }));

vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({ $queryRawUnsafe: h.queryRaw }),
}));
vi.mock('@/lib/tenant/context', () => ({
  getCurrentTenantId: () => 't1',
}));

import {
  eventHostClause,
  funnelIdsForPages,
  resolveDomainParams,
  orderHostClause,
  resolveDomainParam,
  urlHostSql,
} from './domain-filter';
import {
  queryAttributedOrders,
  queryMethodChargesByVisitor,
  queryOrderRows,
  queryVisitorCount,
} from './funnel-stats-queries';

const HOST_RE = '^[a-z][a-z0-9+.-]*://(?:[^/?#@]*@)?([^/?#:]+)';
const since = new Date('2026-01-01T00:00:00Z');
const until = new Date('2026-01-02T00:00:00Z');

beforeEach(() => {
  h.queryRaw.mockReset();
  h.queryRaw.mockResolvedValue([]);
});

describe('host clauses', () => {
  it('adds nothing without a host', () => {
    const params: unknown[] = ['t1'];
    expect(eventHostClause(null, params)).toBe('');
    expect(orderHostClause(undefined, params)).toBe('');
    expect(params).toEqual(['t1']);
  });

  it('matches events on the host parsed out of their url', () => {
    const params: unknown[] = ['t1', since];
    const clause = eventHostClause('shop.test', params);
    expect(clause).toBe(` AND substring(lower("url") from '${HOST_RE}') = $3`);
    expect(params).toEqual(['t1', since, 'shop.test']);
  });

  it('matches orders on storefrontHost, falling back to the firstSeenUrl host', () => {
    const params: unknown[] = ['t1'];
    const clause = orderHostClause('shop.test', params, 'x');
    expect(clause).toBe(
      ` AND COALESCE(NULLIF(lower(x."attribution"->>'storefrontHost'), ''), ${urlHostSql(`x."attribution"->>'firstSeenUrl'`)}) = $2`,
    );
    expect(params).toEqual(['t1', 'shop.test']);
  });
});

describe('resolveDomainParam', () => {
  const options = [
    { id: 'd1', host: 'a.test' },
    { id: 'd2', host: 'b.test' },
  ];

  it('accepts a bound host, case-insensitively', () => {
    expect(resolveDomainParam(' B.test ', options)).toBe('b.test');
  });

  it('ignores unknown or empty values', () => {
    expect(resolveDomainParam('evil.test', options)).toBeNull();
    expect(resolveDomainParam('', options)).toBeNull();
    expect(resolveDomainParam(null, options)).toBeNull();
  });

  it('ignores the param when there is nothing to choose between', () => {
    expect(resolveDomainParam('a.test', [options[0]])).toBeNull();
    expect(resolveDomainParam('a.test', [])).toBeNull();
  });
});

describe('funnelIdsForPages', () => {
  it('keeps funnels with at least one step on an attached page', () => {
    const funnels = [
      { id: 'f1', steps: [{ stepSlug: 'lp', pageId: 'p1' }, { stepSlug: 'co', pageId: 'p9' }] },
      { id: 'f2', steps: [{ stepSlug: 'lp', pageId: 'p2' }] },
      { id: 'f3', steps: null },
      { id: 'f4', steps: [null, 'p1', { pageId: 3 }] },
    ];
    expect(funnelIdsForPages(funnels, ['p1', 'p3'])).toEqual(['f1']);
    expect(funnelIdsForPages(funnels, [])).toEqual([]);
  });

  it('also keeps funnels whose own URL is on the domain', () => {
    const funnels = [
      { id: 'f1', steps: [{ pageId: 'p1' }], urlDomainId: 'd2' },
      { id: 'f2', steps: [{ pageId: 'p1' }], urlDomainId: null },
    ];
    expect(funnelIdsForPages(funnels, [], new Map(), ['d2'])).toEqual(['f1']);
    expect(funnelIdsForPages(funnels, ['p1'], new Map(), ['d1'])).toEqual(['f1', 'f2']);
  });

  it('decides by landing pages, not by shared error or thank-you pages', () => {
    const funnels = [
      { id: 'f1', steps: [{ pageId: 'ty' }, { pageId: 'err' }, { pageId: 'lp-a' }] },
      { id: 'f2', steps: [{ pageId: 'ty' }, { pageId: 'err' }, { pageId: 'lp-b' }] },
      { id: 'f3', steps: [{ pageId: 'co' }, { pageId: 'ty' }] },
    ];
    const types = new Map([
      ['ty', 'THANKYOU'],
      ['err', 'ERROR'],
      ['lp-a', 'CUSTOM'],
      ['lp-b', 'CUSTOM'],
      ['co', 'CHECKOUT'],
    ]);
    expect(funnelIdsForPages(funnels, ['err', 'ty', 'lp-a'], types)).toEqual(['f1']);
    expect(funnelIdsForPages(funnels, ['co'], types)).toEqual(['f3']);
  });
});

describe('resolveDomainParams', () => {
  const options = [
    { id: 'd1', host: 'a.com' },
    { id: 'd2', host: 'b.com' },
    { id: 'd3', host: 'c.com' },
  ];

  it('keeps every bound host once, dropping unknown ones', () => {
    expect(resolveDomainParams(['A.com', 'c.com', 'a.com', 'x.com', ''], options)).toEqual(['a.com', 'c.com']);
  });
});

describe('queries with a host', () => {
  it('appends the event host clause after the visitor filter', async () => {
    await queryVisitorCount(null, since, until, true, ['v1'], 'shop.test');
    const [sql, ...params] = h.queryRaw.mock.calls[0];
    expect(sql).toContain('"visitorId" = ANY($4)');
    expect(sql).toContain(`substring(lower("url") from '${HOST_RE}') = $5`);
    expect(params).toEqual(['t1', since, until, ['v1'], 'shop.test']);
  });

  it('leaves the visit query unchanged without a host', async () => {
    await queryVisitorCount(null, since, until, true);
    const [sql, ...params] = h.queryRaw.mock.calls[0];
    expect(sql).not.toContain('substring');
    expect(params).toEqual(['t1', since, until]);
  });

  it('filters attributed orders by storefront host and returns their currency', async () => {
    h.queryRaw.mockResolvedValue([
      { orderId: 'o1', funnelId: 'f1', visitorId: 'v1', capturedTotal: 500, currencyCode: 'EUR', status: 'PAID', createdAt: since },
    ]);
    const rows = await queryAttributedOrders('f1', since, until, { host: 'shop.test' });
    const [sql, ...params] = h.queryRaw.mock.calls[0];
    expect(sql).toContain(`o."attribution"->>'storefrontHost'`);
    expect(params).toEqual(['t1', expect.any(Array), since, until, 'f1', 'shop.test']);
    expect(rows[0].currencyCode).toBe('EUR');
  });

  it('builds the order row query from whichever bounds are given', async () => {
    await queryOrderRows({ saleRefs: ['s1', 's2'], host: 'shop.test' });
    const [sql, ...params] = h.queryRaw.mock.calls[0];
    expect(sql).toContain('o."saleRef" = ANY($2)');
    expect(sql).toContain("o.\"attribution\"->>'storefrontHost'");
    expect(sql).not.toContain('"createdAt" >=');
    expect(params).toEqual(['t1', ['s1', 's2'], 'shop.test']);
  });

  it('scopes payment charges by host alone', async () => {
    await queryMethodChargesByVisitor(since, until, null, 'shop.test');
    const [sql, ...params] = h.queryRaw.mock.calls[0];
    expect(sql).not.toContain("'visitorId' = ANY");
    expect(params).toEqual(['t1', since, until, 'shop.test']);
  });
});
