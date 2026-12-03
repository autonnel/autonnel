import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { AuditRepository, AUDIT_RETENTION_MS } from './repository';

const T0 = new Date('2026-12-02T10:00:00Z');

const row = (over: Record<string, unknown> = {}) => ({
  id: 'a1',
  seq: 7n,
  tenantId: 't1',
  occurredAt: T0,
  actorKind: 'session',
  actorUserId: 'u1',
  apiKeyId: null,
  agentActionId: null,
  ip: '1.2.3.4',
  userAgent: 'UA',
  action: 'page.published',
  entityType: 'page',
  entityId: 'p1',
  entityLabel: 'Landing',
  summary: 'Published',
  changes: null,
  context: { scoped: true, funnelIds: ['fA'], pages: [] },
  requestPath: '/api/pages/p1',
  coalesceKey: null,
  ...over,
});

function makeDb(rows: any[]) {
  return {
    auditLog: {
      findMany: vi.fn(async ({ take }: any) => rows.slice(0, take)),
      deleteMany: vi.fn(async () => ({ count: 4 })),
    },
    user: {
      findMany: vi.fn(async () => [
        { id: 'u1', name: 'Ann', email: 'ann@example.com' },
        { id: 'u2', name: null, email: 'bob@example.com' },
      ]),
    },
    apiKey: { findMany: vi.fn(async () => [{ id: 'k1', name: 'CI bot', prefix: 'ak_12' }]) },
  };
}

const all = { visible: { all: true as const } };

describe('AuditRepository.list', () => {
  let db: ReturnType<typeof makeDb>;
  beforeEach(() => {
    db = makeDb([row()]);
  });

  it('returns views with ISO dates, seq as a string and a resolved actor label', async () => {
    const out = await new AuditRepository(db).list({}, all);
    expect(out.nextCursor).toBeNull();
    expect(out.rows[0]).toMatchObject({
      id: 'a1',
      seq: '7',
      occurredAt: T0.toISOString(),
      actorKind: 'session',
      actorLabel: 'Ann',
      requestPath: '/api/pages/p1',
    });
    expect(out.rows[0]).not.toHaveProperty('tenantId');
    expect(out.rows[0]).not.toHaveProperty('coalesceKey');
  });

  it('labels every actor kind', async () => {
    db = makeDb([
      row({ id: '1', actorKind: 'session', actorUserId: 'u2' }),
      row({ id: '2', actorKind: 'mcp', actorUserId: 'u1', apiKeyId: 'k1' }),
      row({ id: '3', actorKind: 'agent', actorUserId: 'u1', agentActionId: 'act1' }),
      row({ id: '4', actorKind: 'watch', actorUserId: 'u1' }),
      row({ id: '5', actorKind: 'cron', actorUserId: null }),
      row({ id: '6', actorKind: 'cli', actorUserId: null }),
      row({ id: '7', actorKind: 'system', actorUserId: null }),
      row({ id: '8', actorKind: 'session', actorUserId: 'gone' }),
    ]);
    const out = await new AuditRepository(db).list({}, all);
    expect(out.rows.map((r) => r.actorLabel)).toEqual([
      'bob@example.com',
      'CI bot (Ann)',
      'Assistant for Ann',
      'Watch by Ann',
      'Scheduled task',
      'CLI',
      'System',
      'Deleted user',
    ]);
  });

  it('applies every filter, newest first, and caps the page at 200', async () => {
    const from = new Date('2026-11-01T00:00:00Z');
    const to = new Date('2026-12-01T00:00:00Z');
    await new AuditRepository(db).list(
      { from, to, actorKind: 'mcp', actorUserId: 'u1', apiKeyId: 'k1', actionPrefix: 'page.', entityType: 'page', entityId: 'p1', q: 'land', limit: 5000 },
      all,
    );
    const args = db.auditLog.findMany.mock.calls[0]![0];
    expect(args.take).toBe(201);
    expect(args.orderBy).toEqual([{ occurredAt: 'desc' }, { id: 'desc' }]);
    expect(args.where.AND).toEqual(
      expect.arrayContaining([
        { occurredAt: { gte: from } },
        { occurredAt: { lte: to } },
        { actorKind: 'mcp' },
        { actorUserId: 'u1' },
        { apiKeyId: 'k1' },
        { action: { startsWith: 'page.' } },
        { entityType: 'page' },
        { entityId: 'p1' },
        { OR: [{ summary: { contains: 'land', mode: 'insensitive' } }, { entityLabel: { contains: 'land', mode: 'insensitive' } }] },
      ]),
    );
  });

  it('scopes restricted readers to tenant-wide entries and their funnels', async () => {
    await new AuditRepository(db).list({}, { visible: { all: false, funnelIds: ['fA'] } });
    const where = db.auditLog.findMany.mock.calls[0]![0].where;
    expect(where.AND).toContainEqual({
      OR: [
        { context: { path: ['scoped'], equals: false } },
        { context: { path: ['funnelIds'], array_contains: ['fA'] } },
      ],
    });
  });

  it('pages with an opaque cursor', async () => {
    db = makeDb([row({ id: 'a3' }), row({ id: 'a2' }), row({ id: 'a1' })]);
    const repo = new AuditRepository(db);
    const first = await repo.list({ limit: 2 }, all);
    expect(first.rows.map((r) => r.id)).toEqual(['a3', 'a2']);
    expect(first.nextCursor).toEqual(expect.any(String));
    await repo.list({ limit: 2, cursor: first.nextCursor! }, all);
    const where = db.auditLog.findMany.mock.calls[1]![0].where;
    expect(where.AND).toContainEqual({
      OR: [{ occurredAt: { lt: T0 } }, { occurredAt: T0, id: { lt: 'a2' } }],
    });
  });

  it('ignores a malformed cursor', async () => {
    await new AuditRepository(db).list({ cursor: '!!not-a-cursor' }, all);
    expect(db.auditLog.findMany.mock.calls[0]![0].where.AND).toEqual([]);
  });
});

describe('AuditRepository.exportRows', () => {
  it('returns up to the row cap with the same filters', async () => {
    const db = makeDb(Array.from({ length: 30 }, (_, i) => row({ id: `a${i}` })));
    const out = await new AuditRepository(db).exportRows({ entityType: 'page' }, all, 25);
    expect(out).toHaveLength(25);
    expect(db.auditLog.findMany.mock.calls[0]![0].where.AND).toContainEqual({ entityType: 'page' });
  });
});

describe('AuditRepository.deleteBefore', () => {
  it('deletes rows older than the cutoff on the cross-tenant client', async () => {
    expect(AUDIT_RETENTION_MS).toBe(365 * 24 * 60 * 60_000);
    const base = makeDb([]);
    const cutoff = new Date('2025-12-02T00:00:00Z');
    expect(await new AuditRepository(null, base).deleteBefore(cutoff)).toBe(4);
    expect(base.auditLog.deleteMany).toHaveBeenCalledWith({ where: { occurredAt: { lt: cutoff } } });
  });
});

describe('AuditRepository event reads', () => {
  it('recordedAt is stamped by the database, never sent by the client', () => {
    const model = /model AuditLog \{[\s\S]*?\n\}/.exec(readFileSync('prisma/schema.prisma', 'utf8'))![0];
    expect(model).toMatch(/\n\s*recordedAt\s+DateTime\s+@default\(dbgenerated\("now\(\)"\)\)/);
  });

  // Rows carry the database's insert time and the cut is taken from the database's now(), so a worker clock
  // 30 s behind the database (T0 here) does not change which rows are cut.
  const DB_NOW = new Date(T0.getTime() + 30_000);
  const withDbClock = (db: any) => Object.assign(db, { $queryRaw: vi.fn(async () => [{ dbNow: DB_NOW }]) });

  it('queries one tenant after the cursor in seq order with the trigger filters', async () => {
    const db = withDbClock(makeDb([row({ seq: 8n, recordedAt: new Date(T0.getTime() - 60_000) })]));
    const out = await new AuditRepository(db).readEvents({
      tenantId: 't1', after: 7n, lagMs: 10_000, actions: ['page.deleted', 'page.unpublished'], entityType: 'page', entityIds: ['p1'], limit: 50,
    });
    expect(out.map((e) => e.seq)).toEqual(['8']);
    expect(db.auditLog.findMany).toHaveBeenCalledWith({
      where: { tenantId: 't1', seq: { gt: 7n }, action: { in: ['page.deleted', 'page.unpublished'] }, entityType: 'page', entityId: { in: ['p1'] } },
      orderBy: { seq: 'asc' },
      take: 50,
    });
  });

  it('hasEventsAfter looks past the cursor with the trigger filters and no lag window', async () => {
    const db: any = { auditLog: { findFirst: vi.fn(async () => ({ id: 'x' })) } };
    const repo = new AuditRepository(db);
    expect(await repo.hasEventsAfter({ tenantId: 't1', after: 7n, actions: ['page.deleted'], entityType: 'page', entityIds: ['p1'] })).toBe(true);
    expect(db.auditLog.findFirst).toHaveBeenCalledWith({
      where: { tenantId: 't1', seq: { gt: 7n }, action: { in: ['page.deleted'] }, entityType: 'page', entityId: { in: ['p1'] } },
      select: { id: true },
    });
    db.auditLog.findFirst.mockResolvedValueOnce(null);
    expect(await repo.hasEventsAfter({ tenantId: 't1', after: 7n, actions: ['page.deleted'] })).toBe(false);
    expect(await repo.hasEventsAfter({ tenantId: 't1', after: 7n, actions: [] })).toBe(false);
  });

  it('stops at the first entry inserted inside the lag window by the database clock, even when its occurredAt is old', async () => {
    const old = new Date(T0.getTime() - 60_000);
    const db = withDbClock(makeDb([
      row({ id: 'a', seq: 8n, occurredAt: old, recordedAt: old }),
      row({ id: 'b', seq: 9n, occurredAt: old, recordedAt: new Date(T0.getTime() + 25_000) }),
      row({ id: 'c', seq: 10n, occurredAt: old, recordedAt: new Date(T0.getTime() + 15_000) }),
    ]));
    const out = await new AuditRepository(db).readEvents({ tenantId: 't1', after: 7n, lagMs: 10_000, actions: ['page.published'], limit: 50 });
    expect(out.map((e) => e.id)).toEqual(['a']);
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('recentEvents reads the newest visible entries matching a trigger since a date', async () => {
    const db = makeDb([row({ seq: 9n }), row({ id: 'b', seq: 8n })]);
    const since = new Date(T0.getTime() - 30 * 86_400_000);
    const out = await new AuditRepository(db).recentEvents(
      { actions: ['page.deleted'], entityType: 'page', entityIds: ['p1'], since, limit: 500 },
      { visible: { all: false, funnelIds: ['f1'] } },
    );
    expect(out.map((e) => e.seq)).toEqual(['9', '8']);
    const args = db.auditLog.findMany.mock.calls[0][0];
    expect(args.orderBy).toEqual({ seq: 'desc' });
    expect(args.take).toBe(500);
    expect(args.where.AND).toEqual(expect.arrayContaining([
      { action: { in: ['page.deleted'] } },
      { entityType: 'page' },
      { entityId: { in: ['p1'] } },
      { occurredAt: { gte: since } },
      expect.objectContaining({ OR: expect.any(Array) }),
    ]));
    expect(await new AuditRepository(db).recentEvents({ actions: [], since, limit: 5 }, all)).toEqual([]);
  });

  it('reads nothing without actions and gives 0 as the latest seq of an empty log', async () => {
    const db: any = { ...makeDb([row()]), auditLog: { ...makeDb([]).auditLog, aggregate: vi.fn(async () => ({ _max: { seq: null } })) } };
    const repo = new AuditRepository(db);
    expect(await repo.readEvents({ tenantId: 't1', after: 0n, lagMs: 10_000, actions: [], limit: 50 })).toEqual([]);
    expect(await repo.latestSeq('t1')).toBe(0n);
    db.auditLog.aggregate.mockResolvedValueOnce({ _max: { seq: 41n } });
    expect(await repo.latestSeq('t1')).toBe(41n);
    expect(db.auditLog.aggregate).toHaveBeenLastCalledWith({ where: { tenantId: 't1' }, _max: { seq: true } });
  });
});
