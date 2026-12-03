import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ queryRaw: vi.fn() }));

vi.mock('@/lib/db', () => ({
  getBasePrisma: () => ({ $queryRawUnsafe: h.queryRaw }),
}));
vi.mock('@/lib/tenant/context', () => ({
  getCurrentTenantId: () => 't1',
}));

import {
  clickIdVisitorClause,
  queryAttributedOrders,
  queryMethodChargesByVisitor,
  queryStepVisitorCounts,
  queryVisitorCount,
  queryVisitorSourceRows,
} from './funnel-stats-queries';
import { parseClickIdOnly } from './analytics-helpers';

const since = new Date('2026-01-01T00:00:00Z');
const until = new Date('2026-01-02T00:00:00Z');
const lastSql = () => h.queryRaw.mock.calls[0][0] as string;
const lastParams = () => h.queryRaw.mock.calls[0].slice(1);

beforeEach(() => {
  h.queryRaw.mockReset();
  h.queryRaw.mockResolvedValue([]);
});

describe('parseClickIdOnly', () => {
  it('is on by default and when the checkbox posts clid=1', () => {
    expect(parseClickIdOnly(new URLSearchParams(''))).toBe(true);
    expect(parseClickIdOnly(new URLSearchParams('clid=0&clid=1'))).toBe(true);
  });

  it('is off when only the hidden clid=0 is posted', () => {
    expect(parseClickIdOnly(new URLSearchParams('clid=0'))).toBe(false);
  });
});

describe('clickIdVisitorClause', () => {
  it('adds nothing when disabled', () => {
    expect(clickIdVisitorClause(false, 'x')).toBe('');
    expect(clickIdVisitorClause(undefined, 'x')).toBe('');
  });

  it('checks for a page_view with click ids for the given visitor, tenant bound as $1', () => {
    const clause = clickIdVisitorClause(true, 'o."visitorId"');
    expect(clause).toContain('ce."tenantId" = $1');
    expect(clause).toContain('ce."visitorId" = o."visitorId"');
    expect(clause).toContain(`ce."metadata"->'clickIds' <> '{}'::jsonb`);
    expect(clause).toContain('fbclid|gclid|gbraid|wbraid|ttclid|msclkid');
  });

  it('only accepts a click-id landing from a non-data-center network', () => {
    const clause = clickIdVisitorClause(true, 'o."visitorId"');
    expect(clause).toContain('(ce."asn" IS NULL OR ce."asn" <> ALL(ARRAY[32934,');
  });
});

describe('queries with clickIdOnly', () => {
  it('qualifies the event visitor with the outer table so the subquery does not self-match', async () => {
    await queryVisitorCount(null, since, until, true, null, null, true);
    expect(lastSql()).toContain('ce."visitorId" = "user_activity_events"."visitorId"');
    expect(lastParams()).toEqual(['t1', since, until]);
  });

  it('leaves queries unchanged when off', async () => {
    await queryStepVisitorCounts(null, since, until, null, null, false);
    expect(lastSql()).not.toContain('EXISTS');
  });

  it('applies to step counts and source rows', async () => {
    await queryStepVisitorCounts('f1', since, until, ['v1'], null, true);
    expect(lastSql()).toContain('EXISTS');
    expect(lastParams()).toEqual(['t1', since, until, 'f1', ['v1']]);
    h.queryRaw.mockClear();
    await queryVisitorSourceRows(null, since, until, true, null, true);
    expect(lastSql()).toContain('EXISTS');
  });

  it('matches orders and charges through the attribution visitor', async () => {
    await queryAttributedOrders(null, since, until, { allTraffic: true, clickIdOnly: true });
    expect(lastSql()).toContain(`ce."visitorId" = o."attribution"->>'visitorId'`);
    h.queryRaw.mockClear();
    await queryMethodChargesByVisitor(since, until, null, null, true);
    expect(lastSql()).toContain(`ce."visitorId" = o."attribution"->>'visitorId'`);
  });
});
