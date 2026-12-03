import { describe, it, expect, vi } from 'vitest';

// Audit rows are covered by the *.audit tests; here they would only hit the dummy test database.
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: () => undefined,
}));
import { MemoryCacheAdapter, setCache } from '@/lib/adapters/cache';
import { cachedEventTriggers } from './event-index';
import { WatchRepository } from './repository';

const T0 = new Date('2026-12-02T10:00:00Z');

const matchValue = (actual: any, cond: any): boolean => {
  if (cond instanceof Date) return actual instanceof Date && actual.getTime() === cond.getTime();
  if (cond && typeof cond === 'object') {
    if ('not' in cond) return actual !== cond.not;
    if ('gt' in cond) return actual != null && actual > cond.gt;
    if ('lte' in cond) return actual != null && actual <= cond.lte;
    if ('lt' in cond) return actual != null && actual < cond.lt;
    if ('in' in cond) return cond.in.includes(actual);
    if ('notIn' in cond) return !cond.notIn.includes(actual);
  }
  return actual === cond;
};
const match = (r: any, w: any): boolean =>
  Object.entries(w).every(([k, v]: [string, any]) =>
    k === 'OR' ? v.some((c: any) => match(r, c)) : matchValue(r[k], v),
  );

function makeDb(seed: any[] = []) {
  const rows = seed.map((r) => ({ ...r }));
  const runs: any[] = [];
  const watch = {
    rows,
    count: vi.fn(async () => rows.length),
    findFirst: vi.fn(async ({ where }: any) => rows.find((r) => match(r, where)) ?? null),
    findMany: vi.fn(async ({ where, orderBy, take }: any = {}) => {
      let out = rows.filter((r) => match(r, where ?? {}));
      if (orderBy?.nextRunAt === 'asc') out = out.sort((a, b) => a.nextRunAt - b.nextRunAt);
      return take ? out.slice(0, take) : out;
    }),
    create: vi.fn(async ({ data }: any) => {
      const row = { id: `w${rows.length + 1}`, createdAt: T0, updatedAt: T0, consecutiveErrors: 0, lockedUntil: null, lastRunAt: null, lastAlertAt: null, pausedReason: null, ...data };
      rows.push(row);
      return row;
    }),
    update: vi.fn(async ({ where, data }: any) => {
      const row = rows.find((r) => r.id === where.id);
      if (!row) throw new Error('missing');
      Object.assign(row, data);
      return row;
    }),
    updateMany: vi.fn(async ({ where, data }: any) => {
      const hit = rows.filter((r) => match(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    }),
    deleteMany: vi.fn(async ({ where }: any) => {
      const hit = rows.filter((r) => match(r, where));
      hit.forEach((r) => rows.splice(rows.indexOf(r), 1));
      return { count: hit.length };
    }),
  };
  const run = {
    rows: runs,
    create: vi.fn(async ({ data }: any) => {
      const row = { id: `r${runs.length + 1}`, ...data };
      runs.push(row);
      return row;
    }),
    findMany: vi.fn(async ({ where, take }: any) => runs.filter((r) => match(r, where)).slice(0, take ?? runs.length)),
    updateMany: vi.fn(async ({ where, data }: any) => {
      const hit = runs.filter((r) => match(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    }),
    findFirst: vi.fn(async ({ where, orderBy }: any) => {
      const pool = orderBy?.startedAt === 'desc' ? [...runs].sort((a, b) => b.startedAt - a.startedAt) : runs;
      const r = pool.find((x) => match(x, where));
      return r ? { ...r, watch: rows.find((w) => w.id === r.watchId) ?? null } : null;
    }),
    deleteMany: vi.fn(async ({ where }: any) => {
      const hit = runs.filter((r) => r.startedAt < where.startedAt.lt);
      hit.forEach((r) => runs.splice(runs.indexOf(r), 1));
      return { count: hit.length };
    }),
  };
  const keyRows: any[] = [];
  const key = {
    rows: keyRows,
    upsert: vi.fn(async ({ where, create, update }: any) => {
      const hit = keyRows.find((k) => k.watchId === where.watchId_key.watchId && k.key === where.watchId_key.key);
      if (hit) return Object.assign(hit, update);
      const row = { id: `k${keyRows.length + 1}`, ...create };
      keyRows.push(row);
      return row;
    }),
    updateMany: vi.fn(async ({ where, data }: any) => {
      const hit = keyRows.filter((k) => match(k, where));
      hit.forEach((k) => Object.assign(k, data));
      return { count: hit.length };
    }),
    createMany: vi.fn(async ({ data, skipDuplicates }: any) => {
      let count = 0;
      for (const d of data) {
        if (keyRows.some((k) => k.watchId === d.watchId && k.key === d.key)) {
          if (!skipDuplicates) throw new Error('duplicate key');
          continue;
        }
        keyRows.push({ id: `k${keyRows.length + 1}`, ...d });
        count++;
      }
      return { count };
    }),
    count: vi.fn(async ({ where }: any) => keyRows.filter((k) => match(k, where)).length),
  };
  const db: any = { agentWatch: watch, agentWatchRun: run, agentWatchKey: key };
  db.$transaction = vi.fn(async (arg: any) => (typeof arg === 'function' ? arg(db) : Promise.all(arg)));
  return db;
}

const row = (over: Record<string, any> = {}) => ({
  id: 'w1',
  ownerId: 'u1',
  name: 'N',
  sentence: 'S',
  spec: { kind: 'x' },
  state: 'ok',
  pausedReason: null,
  consecutiveErrors: 0,
  nextRunAt: new Date('2026-12-02T09:00:00Z'),
  lastRunAt: null,
  lastAlertAt: null,
  lockedUntil: null,
  linkOrigin: null,
  createdAt: T0,
  updatedAt: T0,
  ...over,
});

describe('WatchRepository', () => {
  it('claimDue skips locked, paused and future rows', async () => {
    const db = makeDb([
      row({ id: 'due' }),
      row({ id: 'locked', lockedUntil: new Date('2026-12-02T10:30:00Z') }),
      row({ id: 'expiredLock', lockedUntil: new Date('2026-12-02T09:30:00Z') }),
      row({ id: 'paused', state: 'paused' }),
      row({ id: 'future', nextRunAt: new Date('2026-12-02T11:00:00Z') }),
    ]);
    const repo = new WatchRepository(db as any);
    const claimed = await repo.claimDue(T0, 10, 60_000);
    expect(claimed.map((w) => w.id).sort()).toEqual(['due', 'expiredLock']);
    expect(db.agentWatch.rows.find((r: any) => r.id === 'due').lockedUntil).toEqual(new Date(T0.getTime() + 60_000));
  });

  it('claimDue limited to ids claims only those', async () => {
    const db = makeDb([row({ id: 'a' }), row({ id: 'b' }), row({ id: 'c', state: 'paused' })]);
    const claimed = await new WatchRepository(db as any).claimDue(T0, 10, 60_000, ['b', 'c']);
    expect(claimed.map((w) => w.id)).toEqual(['b']);
  });

  it('markDue brings event watches forward, never later, and leaves paused ones', async () => {
    const later = new Date('2026-12-03T10:00:00Z');
    const earlier = new Date('2026-12-02T09:00:00Z');
    const db = makeDb([
      row({ id: 'idle', nextRunAt: later }),
      row({ id: 'due', nextRunAt: earlier }),
      row({ id: 'paused', state: 'paused', nextRunAt: later }),
      row({ id: 'other', nextRunAt: later }),
    ]);
    const marked = await new WatchRepository(db as any).markDue(['idle', 'due', 'paused'], T0);
    expect(marked).toBe(1);
    const at = (id: string) => db.agentWatch.rows.find((r: any) => r.id === id).nextRunAt;
    expect([at('idle'), at('due'), at('paused'), at('other')]).toEqual([T0, earlier, later, later]);
  });

  it('markDue holds a watch that ran within the minimum gap until the gap has passed, and markDueAt sets an exact time', async () => {
    const later = new Date('2026-12-03T10:00:00Z');
    const db = makeDb([
      row({ id: 'recent', nextRunAt: later, lastRunAt: new Date(T0.getTime() - 20_000) }),
      row({ id: 'long-ago', nextRunAt: later, lastRunAt: new Date(T0.getTime() - 120_000) }),
      row({ id: 'soon', nextRunAt: new Date(T0.getTime() + 10_000), lastRunAt: new Date(T0.getTime() - 20_000) }),
    ]);
    const repo = new WatchRepository(db as any);
    expect(await repo.markDue(['recent', 'long-ago', 'soon'], T0)).toBe(2);
    const at = (id: string) => db.agentWatch.rows.find((r: any) => r.id === id).nextRunAt;
    expect([at('recent'), at('long-ago'), at('soon')]).toEqual([new Date(T0.getTime() + 40_000), T0, new Date(T0.getTime() + 10_000)]);
    expect(await repo.markDueAt('recent', new Date(T0.getTime() + 12_000))).toBe(true);
    expect(await repo.markDueAt('recent', new Date(T0.getTime() + 50_000))).toBe(false);
    expect(at('recent')).toEqual(new Date(T0.getTime() + 12_000));
  });

  it('eventTriggers lists active event watches with their exact actions', async () => {
    const event = (actions: string[], extra = {}, more: Record<string, unknown> = {}) => ({ trigger: { events: { actions, ...extra } }, observe: [], judge: { tier: 'A' }, ...more });
    const db = makeDb([
      row({ id: 'sched', spec: { schedule: { cron: '0 9 * * *', timezone: 'UTC' } } }),
      row({ id: 'ev', spec: event(['page.deleted', 'page.deleted'], { entityType: 'page', entityIds: ['p1'] }) }),
      row({ id: 'wild', spec: event(['page.*']) }),
      row({ id: 'paused', state: 'paused', spec: event(['page.deleted']) }),
      row({ id: 'llm', spec: event(['page.deleted'], {}, { judge: { tier: 'B' } }) }),
      row({ id: 'heavy', spec: event(['page.deleted'], {}, { observe: [{}, {}, {}] }) }),
      row({ id: 'two', spec: event(['page.deleted'], {}, { observe: [{}, {}] }) }),
    ]);
    const triggers = await new WatchRepository(db as any).eventTriggers();
    expect(triggers.map((t) => t.id)).toEqual(['ev', 'wild', 'llm', 'heavy', 'two']);
    expect(triggers[0]).toEqual({ id: 'ev', actions: ['page.deleted'], entityType: 'page', entityIds: ['p1'], fast: true });
    expect(triggers.map((t) => t.fast)).toEqual([true, true, false, false, true]);
    expect(triggers[1]!.actions).toContain('page.published');
    expect(triggers[1]!.actions).not.toContain('page.content_saved');
  });

  it('pendingEventWatchIds asks once for all watches, with each trigger as a filter past its own cursor', async () => {
    const db = makeDb([]);
    const base = { $queryRawUnsafe: vi.fn(async () => [{ id: 'w2' }]) };
    const ids = await new WatchRepository(db as any, base).pendingEventWatchIds('t1', [
      { id: 'w1', actions: ['page.deleted'], entityType: null, entityIds: null, fast: true },
      { id: 'w2', actions: ['funnel.updated'], entityType: 'funnel', entityIds: ['f1'], fast: true },
    ]);
    expect(ids).toEqual(['w2']);
    expect(base.$queryRawUnsafe).toHaveBeenCalledTimes(1);
    const [sql, ...params] = base.$queryRawUnsafe.mock.calls[0] as unknown as [string, ...unknown[]];
    expect(sql.match(/UNION ALL/g)).toHaveLength(1);
    expect(sql).toContain('a.seq > w."eventCursor"');
    expect(sql).toContain('w."eventCursor" IS NULL');
    expect(params).toEqual(['t1', ['page.deleted'], 'w1', ['funnel.updated'], 'funnel', ['f1'], 'w2']);
    expect(await new WatchRepository(db as any, base).pendingEventWatchIds('t1', [])).toEqual([]);
    expect(base.$queryRawUnsafe).toHaveBeenCalledTimes(1);
  });

  it('drops the cached event index on create, update and delete', async () => {
    setCache(new MemoryCacheAdapter());
    const db = makeDb([]);
    const repo = new WatchRepository(db as any);
    const load = vi.fn(async () => []);
    const prime = () => cachedEventTriggers('default', load);
    await prime();
    const w = await repo.create({ ownerId: 'u1', name: 'N', sentence: 'S', spec: {}, nextRunAt: T0, linkOrigin: null });
    await prime();
    await repo.update(w.id, { state: 'paused' });
    await prime();
    await repo.remove(w.id);
    await prime();
    await prime();
    expect(load).toHaveBeenCalledTimes(4);
  });

  it('claimDue gives a row to only one of two concurrent callers', async () => {
    const db = makeDb([row()]);
    const a = new WatchRepository(db as any);
    const b = new WatchRepository(db as any);
    const [x, y] = await Promise.all([a.claimDue(T0, 10, 60_000), b.claimDue(T0, 10, 60_000)]);
    expect(x.length + y.length).toBe(1);
  });

  it('finishRun clears the lock and inserts the run', async () => {
    const db = makeDb([row({ lockedUntil: new Date('2026-12-02T10:01:00Z') })]);
    const repo = new WatchRepository(db as any);
    const next = new Date('2026-12-02T10:15:00Z');
    const out = await repo.finishRun(
      'w1',
      { state: 'alerting', consecutiveErrors: 0, lastRunAt: T0, lastAlertAt: T0, nextRunAt: next },
      { startedAt: T0.toISOString(), ms: 12, outcome: 'alert', values: { a: 1 }, observation: null, error: null, notified: [{ channel: 'email', status: 'sent' }] },
    );
    const stored = db.agentWatch.rows[0];
    expect(stored.lockedUntil).toBeNull();
    expect(stored.state).toBe('alerting');
    expect(stored.nextRunAt).toEqual(next);
    expect(db.agentWatchRun.rows).toHaveLength(1);
    expect(db.agentWatchRun.rows[0].watchId).toBe('w1');
    expect(out!.applied).toBe(true);
    expect(out!.run.id).toBe('r1');
    expect(out!.run.watchId).toBe('w1');
    expect(out!.run.outcome).toBe('alert');
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });

  const runInput = (over: Record<string, any> = {}) => ({
    startedAt: T0.toISOString(), ms: 1, outcome: 'ok' as const, values: null, observation: null, error: null, notified: null, ...over,
  });
  const patch = (over: Record<string, any> = {}) => ({
    state: 'ok' as const, consecutiveErrors: 0, lastRunAt: T0, nextRunAt: new Date('2026-12-02T10:15:00Z'), ...over,
  });

  it('finishRun keeps a pause made during the run', async () => {
    const db = makeDb([row({ state: 'paused', pausedReason: 'user', lockedUntil: new Date('2026-12-02T10:01:00Z') })]);
    const repo = new WatchRepository(db as any);
    const out = await repo.finishRun('w1', patch({ consecutiveErrors: 3 }), runInput());
    expect(out!.applied).toBe(false);
    const stored = db.agentWatch.rows[0];
    expect(stored.state).toBe('paused');
    expect(stored.pausedReason).toBe('user');
    expect(stored.consecutiveErrors).toBe(0);
    expect(stored.lockedUntil).toBeNull();
    expect(db.agentWatchRun.rows).toHaveLength(1);
  });

  it('finishRun applies a pause set by the runner', async () => {
    const db = makeDb([row()]);
    const out = await new WatchRepository(db as any).finishRun('w1', patch({ state: 'paused', pausedReason: 'errors' }), runInput());
    expect(out!.applied).toBe(true);
    expect(db.agentWatch.rows[0].pausedReason).toBe('errors');
  });

  it('finishRun does not overwrite a user pause with a system pause', async () => {
    const db = makeDb([row({ state: 'paused', pausedReason: 'user' })]);
    const out = await new WatchRepository(db as any).finishRun('w1', patch({ state: 'paused', pausedReason: 'owner gone' }), runInput({ outcome: 'paused' }));
    expect(out!.applied).toBe(false);
    expect(db.agentWatch.rows[0].pausedReason).toBe('user');
  });

  it('lastDecisiveOutcome ignores error, skipped and paused runs', async () => {
    const db = makeDb([row()]);
    const repo = new WatchRepository(db as any);
    expect(await repo.lastDecisiveOutcome('w1')).toBeNull();
    const at = (m: number) => new Date(T0.getTime() + m * 60_000).toISOString();
    await repo.finishRun('w1', patch(), runInput({ startedAt: at(0), outcome: 'ok' }));
    await repo.finishRun('w1', patch(), runInput({ startedAt: at(5), outcome: 'alert' }));
    await repo.finishRun('w1', patch(), runInput({ startedAt: at(10), outcome: 'error' }));
    await repo.finishRun('w1', patch(), runInput({ startedAt: at(15), outcome: 'skipped' }));
    expect(await repo.lastDecisiveOutcome('w1')).toBe('alert');
    await repo.finishRun('w1', patch(), runInput({ startedAt: at(20), outcome: 'recovered' }));
    expect(await repo.lastDecisiveOutcome('w1')).toBe('recovered');
  });

  it('finishRun returns null when the watch was deleted', async () => {
    const db = makeDb();
    const out = await new WatchRepository(db as any).finishRun('gone', patch(), runInput());
    expect(out).toBeNull();
    expect(db.agentWatchRun.rows).toHaveLength(0);
  });

  it('finishRun caps observation by bytes and error by length', async () => {
    const db = makeDb([row()]);
    await new WatchRepository(db as any).finishRun('w1', patch(), runInput({ observation: { t: '\u00e9'.repeat(12000) }, error: 'x'.repeat(5000) }));
    const stored = db.agentWatchRun.rows[0];
    expect(stored.observation.truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(stored.observation))).toBeLessThanOrEqual(16 * 1024 + 64);
    expect(stored.error).toHaveLength(2000);
  });

  it('setRunNotified stores the channel results on the run', async () => {
    const db = makeDb([row()]);
    const repo = new WatchRepository(db as any);
    const out = await repo.finishRun('w1', patch(), runInput());
    await repo.setRunNotified(out!.run.id, [{ channel: 'Me', status: 'sent' }]);
    expect(db.agentWatchRun.rows[0].notified).toEqual([{ channel: 'Me', status: 'sent' }]);
  });

  it('update changes owner', async () => {
    const db = makeDb([row()]);
    const repo = new WatchRepository(db as any);
    const out = await repo.update('w1', { ownerId: 'u2' });
    expect(out?.ownerId).toBe('u2');
    expect(await repo.update('nope', { ownerId: 'u3' })).toBeNull();
  });

  it('count', async () => {
    const db = makeDb([row(), row({ id: 'w2' })]);
    expect(await new WatchRepository(db as any).count()).toBe(2);
  });

  it('deleteRunsBefore uses the base client', async () => {
    const tenantDb = makeDb();
    const baseDb = makeDb();
    baseDb.agentWatchRun.rows.push({ id: 'old', watchId: 'w', startedAt: new Date('2026-01-01') } as any);
    const repo = new WatchRepository(tenantDb as any, baseDb as any);
    expect(await repo.deleteRunsBefore(new Date('2026-06-01'))).toBe(1);
    expect(tenantDb.agentWatchRun.deleteMany).not.toHaveBeenCalled();
  });
});

describe('WatchRepository event cursor', () => {
  it('stores the starting cursor and reads it back as a string', async () => {
    const db = makeDb();
    const repo = new WatchRepository(db as any);
    const created = await repo.create({ ownerId: 'u1', name: 'N', sentence: 'S', spec: {}, nextRunAt: T0, linkOrigin: null, eventCursor: 41n });
    expect(db.agentWatch.rows[0].eventCursor).toBe(41n);
    expect(created.eventCursor).toBe('41');
    await repo.setEventCursor(created.id, 57n);
    expect((await repo.get(created.id))!.eventCursor).toBe('57');
  });

  it('scheduled watches have no cursor', async () => {
    const db = makeDb([row()]);
    expect((await new WatchRepository(db as any).get('w1'))!.eventCursor).toBeNull();
  });
});

describe('WatchRepository event runs', () => {
  const LOCK = new Date('2026-12-02T10:10:00Z');
  const runInput = { startedAt: T0.toISOString(), ms: 1, outcome: 'alert' as const, values: null, observation: null, error: null, notified: null };
  const patch = { state: 'ok' as const, consecutiveErrors: 0, lastRunAt: T0, nextRunAt: new Date('2026-12-03T10:00:00Z'), lastAlertAt: T0 };
  const write = (over: Record<string, any> = {}) => ({
    claimedUntil: LOCK.toISOString(),
    cursor: 120n,
    alerted: [{ key: 'page:p1', firstAlertAt: T0 }],
    seen: ['page:p2'],
    at: T0,
    expireBefore: new Date(T0.getTime() - 60 * 60_000),
    stateFromKeys: true,
    ...over,
  });

  it('writes the run, the state from keys and the cursor in one transaction', async () => {
    const db = makeDb([row({ lockedUntil: LOCK, eventCursor: 100n })]);
    db.agentWatchKey.rows.push(
      { watchId: 'w1', key: 'page:p2', state: 'alerting', lastAlertAt: new Date('2026-12-02T07:00:00Z'), lastSeenAt: new Date('2026-12-01') },
      { watchId: 'w1', key: 'page:old', state: 'alerting', lastAlertAt: new Date('2026-12-02T08:00:00Z'), lastSeenAt: new Date('2026-12-02T08:30:00Z') },
      { watchId: 'w1', key: 'page:held', state: 'alerting', lastAlertAt: new Date('2026-12-02T07:00:00Z'), lastSeenAt: new Date('2026-12-02T09:30:00Z') },
    );
    const out = await new WatchRepository(db).finishRun('w1', patch, runInput, write());
    expect(out!.applied).toBe(true);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    const stored = db.agentWatch.rows[0];
    expect(stored.eventCursor).toBe(120n);
    expect(stored.lockedUntil).toBeNull();
    expect(stored.state).toBe('alerting');
    const keys = Object.fromEntries(db.agentWatchKey.rows.map((k: any) => [k.key, k]));
    expect(keys['page:p1']).toMatchObject({ state: 'alerting', firstAlertAt: T0, lastAlertAt: T0 });
    expect(keys['page:p2'].lastSeenAt).toEqual(T0);
    expect(keys['page:p2'].state).toBe('alerting');
    expect(keys['page:old'].state).toBe('ok');
    expect(keys['page:held'].state).toBe('alerting');
    expect(db.agentWatchRun.rows).toHaveLength(1);
  });

  it('a run that lost its claim records nothing and leaves the cursor, the keys and the new lock alone', async () => {
    const other = new Date('2026-12-02T10:20:00Z');
    const db = makeDb([row({ lockedUntil: other, eventCursor: 100n })]);
    const out = await new WatchRepository(db).finishRun('w1', patch, runInput, write());
    expect(out).toBeNull();
    const stored = db.agentWatch.rows[0];
    expect(stored.eventCursor).toBe(100n);
    expect(stored.lockedUntil).toEqual(other);
    expect(db.agentWatchKey.rows).toHaveLength(0);
    expect(db.agentWatchRun.rows).toHaveLength(0);
  });

  it('a user pause during the run keeps the cursor and releases the lock', async () => {
    const db = makeDb([row({ state: 'paused', lockedUntil: LOCK, eventCursor: 100n })]);
    const out = await new WatchRepository(db).finishRun('w1', patch, runInput, write());
    expect(out!.applied).toBe(false);
    expect(db.agentWatch.rows[0].eventCursor).toBe(100n);
    expect(db.agentWatch.rows[0].lockedUntil).toBeNull();
  });

  it('a pause write without a cursor keeps the cursor', async () => {
    const db = makeDb([row({ lockedUntil: LOCK, eventCursor: 100n })]);
    await new WatchRepository(db).finishRun('w1', { ...patch, state: 'paused', pausedReason: 'x' }, runInput, write({ cursor: undefined, alerted: [], seen: [], stateFromKeys: false }));
    expect(db.agentWatch.rows[0].eventCursor).toBe(100n);
    expect(db.agentWatch.rows[0].state).toBe('paused');
  });

  it('finishIdle expires keys, sets the state and the next run without a run row', async () => {
    const db = makeDb([row({ state: 'alerting', lockedUntil: LOCK, eventCursor: 100n })]);
    db.agentWatchKey.rows.push({ watchId: 'w1', key: 'page:p1', state: 'alerting', lastAlertAt: new Date('2026-12-02T08:00:00Z'), lastSeenAt: new Date('2026-12-02T08:00:00Z') });
    const next = new Date('2026-12-03T10:00:00Z');
    expect(await new WatchRepository(db).finishIdle('w1', { claimedUntil: LOCK.toISOString(), nextRunAt: next, cursor: 130n, expireBefore: new Date('2026-12-02T09:00:00Z') })).toBe(true);
    const stored = db.agentWatch.rows[0];
    expect(stored).toMatchObject({ state: 'ok', nextRunAt: next, eventCursor: 130n, lockedUntil: null });
    expect(db.agentWatchKey.rows[0].state).toBe('ok');
    expect(db.agentWatchRun.rows).toHaveLength(0);
  });

  it('finishIdle keeps an error state and does nothing without the claim', async () => {
    const db = makeDb([row({ state: 'error', lockedUntil: LOCK })]);
    const repo = new WatchRepository(db);
    await repo.finishIdle('w1', { claimedUntil: LOCK.toISOString(), nextRunAt: T0, expireBefore: T0 });
    expect(db.agentWatch.rows[0].state).toBe('error');
    db.agentWatch.rows[0].lockedUntil = new Date('2026-12-02T11:00:00Z');
    expect(await repo.finishIdle('w1', { claimedUntil: LOCK.toISOString(), nextRunAt: new Date('2027-01-01'), expireBefore: T0 })).toBe(false);
    expect(db.agentWatch.rows[0].nextRunAt).toEqual(T0);
  });

  it('runStartsSince lists run starts after a time, oldest first', async () => {
    const db = makeDb([row()]);
    const repo = new WatchRepository(db);
    for (const m of [0, 10, 20]) {
      await repo.finishRun('w1', { state: 'ok', consecutiveErrors: 0, lastRunAt: T0, nextRunAt: T0 }, { ...runInput, startedAt: new Date(T0.getTime() + m * 60_000).toISOString() });
    }
    expect(await repo.runStartsSince('w1', T0)).toEqual([new Date(T0.getTime() + 600_000), new Date(T0.getTime() + 1_200_000)]);
  });
});

describe('WatchRepository collection runs', () => {
  const LOCK = new Date('2026-12-02T10:10:00Z');
  const runInput = { startedAt: T0.toISOString(), ms: 1, outcome: 'alert' as const, values: null, observation: null, error: null, notified: null };
  const patch = { state: 'ok' as const, consecutiveErrors: 0, lastRunAt: T0, nextRunAt: new Date('2026-12-02T10:15:00Z') };
  const foreachState = { lastKey: 'item:p5', rotationStartedAt: T0.toISOString(), rotationRuns: 1, total: 9, lastRotationRuns: null, coverageWarnedAt: null };

  it('writes alerts, recoveries, drops keys outside the collection and stores the rotation', async () => {
    const db = makeDb([row({ lockedUntil: LOCK })]);
    const old = new Date('2026-12-01T00:00:00Z');
    db.agentWatchKey.rows.push(
      { watchId: 'w1', key: 'item:p2', state: 'alerting', lastAlertAt: old, lastSeenAt: old },
      { watchId: 'w1', key: 'item:p3', state: 'alerting', lastAlertAt: old, lastSeenAt: old },
      { watchId: 'w1', key: 'item:gone', state: 'alerting', lastAlertAt: old, lastSeenAt: old },
    );
    const out = await new WatchRepository(db).finishRun('w1', patch, runInput, {
      claimedUntil: LOCK.toISOString(),
      at: T0,
      alerted: [{ key: 'item:p1', firstAlertAt: T0 }],
      seen: [],
      recovered: ['item:p2'],
      checked: ['item:p1', 'item:p2', 'item:p4'],
      present: ['item:p1', 'item:p2', 'item:p3', 'item:p4'],
      foreachState,
      stateFromKeys: true,
    });
    expect(out!.applied).toBe(true);
    const keys = Object.fromEntries(db.agentWatchKey.rows.map((k: any) => [k.key, k]));
    expect(keys['item:p1'].state).toBe('alerting');
    expect(keys['item:p2'].state).toBe('ok');
    expect(keys['item:p3']).toMatchObject({ state: 'alerting', lastSeenAt: T0 });
    expect(keys['item:gone'].state).toBe('ok');
    expect(keys['item:p4']).toMatchObject({ state: 'ok', lastSeenAt: T0 });
    expect(db.agentWatch.rows[0]).toMatchObject({ state: 'alerting', foreachState, lockedUntil: null });
  });

  it('a new spec clears the rotation', async () => {
    const db = makeDb([row({ foreachState })]);
    await new WatchRepository(db).update('w1', { foreachState: null });
    const { Prisma } = await import('@prisma/client');
    expect(db.agentWatch.rows[0].foreachState).toBe(Prisma.DbNull);
  });
});

describe('WatchRepository.alertRunsSince', () => {
  it('reads the alert runs of all watches of a goal since a time, bounded', async () => {
    const findMany = vi.fn(async () => [{ startedAt: T0, notified: [{ channel: 'Me', status: 'sent' }] }]);
    const repo = new WatchRepository({ agentWatchRun: { findMany } } as any);
    const since = new Date(T0.getTime() - 26 * 3600_000);
    expect(await repo.alertRunsSince('g1', since)).toEqual([{ startedAt: T0, notified: [{ channel: 'Me', status: 'sent' }] }]);
    expect(findMany).toHaveBeenCalledWith({
      where: { outcome: 'alert', startedAt: { gte: since }, watch: { goalId: 'g1' } },
      select: { startedAt: true, notified: true },
      orderBy: { startedAt: 'desc' },
      take: 500,
    });
  });
});
