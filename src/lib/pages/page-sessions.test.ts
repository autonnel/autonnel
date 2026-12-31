import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>>, query: vi.fn() }));
vi.mock('@/lib/db', async (importOriginal) => ({
  sharedFlight: (await importOriginal<typeof import('@/lib/db')>()).sharedFlight,
  getBasePrisma: () => ({ $queryRawUnsafe: h.query }),
}));

import { clearPageSessionsCache, countPageSessions, PAGE_SESSIONS_CACHE_TTL_MS, tenantPageSessions } from './page-sessions';

const NOW = new Date('2026-12-03T10:00:00Z').getTime();

beforeEach(() => {
  h.query.mockReset();
  h.query.mockImplementation(async () => h.rows);
  h.rows = [{ pageId: 'p1', visits: 12, adVisits: 3, lastVisitAt: new Date('2026-12-03T09:00:00Z') }];
  clearPageSessionsCache();
});

describe('countPageSessions', () => {
  it('counts any number of pages with one grouped query over the window, without per-page row caps', async () => {
    const ids = Array.from({ length: 2000 }, (_, i) => `p${i}`);
    const out = await countPageSessions('t1', ids, new Date(NOW - 3 * 86_400_000));
    expect(h.query).toHaveBeenCalledTimes(1);
    const [sql, tenantId, since, pageIds] = h.query.mock.calls[0]!;
    expect(sql).toMatch(/GROUP BY s\."pageId"/);
    expect(sql).not.toMatch(/LATERAL|LIMIT/);
    expect(sql).toMatch(/"occurredAt" >= \$2/);
    expect(tenantId).toBe('t1');
    expect(since).toEqual(new Date(NOW - 3 * 86_400_000));
    expect(pageIds).toEqual(ids);
    expect(out.get('p1')).toEqual({ visits: 12, adVisits: 3, lastVisitAt: new Date('2026-12-03T09:00:00Z') });
  });

  it('checks each visitor for an ad click once, not once per page session', async () => {
    await countPageSessions('t1', ['p1'], new Date(NOW));
    const [sql] = h.query.mock.calls[0]!;
    expect(sql).toMatch(/SELECT DISTINCT "visitorId" FROM s/);
    expect(sql.match(/user_activity_events/g)).toHaveLength(1);
  });
});

describe('tenantPageSessions', () => {
  it('reads every page of the tenant with one query and caches it per tenant and window for 5 minutes', async () => {
    const first = await tenantPageSessions('t1', 3, NOW);
    expect(first.get('p1')?.visits).toBe(12);
    const [sql, tenantId, since, ...rest] = h.query.mock.calls[0]!;
    expect(sql).not.toMatch(/ANY/);
    expect([tenantId, since, rest]).toEqual(['t1', new Date(NOW - 3 * 86_400_000), []]);

    await tenantPageSessions('t1', 3, NOW + PAGE_SESSIONS_CACHE_TTL_MS - 1);
    expect(h.query).toHaveBeenCalledTimes(1);
    await tenantPageSessions('t1', 7, NOW);
    await tenantPageSessions('t2', 3, NOW);
    expect(h.query).toHaveBeenCalledTimes(3);
    await tenantPageSessions('t1', 3, NOW + PAGE_SESSIONS_CACHE_TTL_MS);
    expect(h.query).toHaveBeenCalledTimes(4);
  });

  it('shares one query between concurrent callers and does not cache a failure', async () => {
    await Promise.all([tenantPageSessions('t1', 3, NOW), tenantPageSessions('t1', 3, NOW)]);
    expect(h.query).toHaveBeenCalledTimes(1);
    clearPageSessionsCache();
    h.query.mockRejectedValueOnce(new Error('timeout'));
    await expect(tenantPageSessions('t1', 3, NOW)).rejects.toThrow('timeout');
    await expect(tenantPageSessions('t1', 3, NOW)).resolves.toBeInstanceOf(Map);
    expect(h.query).toHaveBeenCalledTimes(3);
  });
});
