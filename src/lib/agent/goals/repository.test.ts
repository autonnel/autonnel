import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuditEntryInput } from '@/lib/audit/types';

const h = vi.hoisted(() => ({ entries: [] as AuditEntryInput[], invalidated: 0 }));
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: (entry: AuditEntryInput) => h.entries.push(entry),
}));
vi.mock('../watches/event-index', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../watches/event-index')>()),
  invalidateEventTriggers: async () => {
    h.invalidated++;
  },
}));

import { GOAL_LIMIT, GoalLimitError, GoalRepository, MIN_TRIGGERED_REVIEW_GAP_MS, REVIEW_INTERVAL_MS, REVIEWS_PER_GOAL_PER_DAY } from './repository';

const T0 = new Date('2026-12-03T10:00:00Z');
const at = (ms: number) => new Date(T0.getTime() + ms);

type Row = Record<string, any>;

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Row[]).some((c) => matches(row, c));
    if (key === 'AND') return (cond as Row[]).every((c) => matches(row, c));
    const value = row[key] ?? null;
    if (cond === null || typeof cond !== 'object' || cond instanceof Date) return +value === +cond || value === cond;
    return Object.entries(cond).every(([op, arg]: [string, any]) => {
      if (op === 'in') return arg.includes(value);
      if (op === 'not') return arg === null ? value !== null : value !== null && value !== arg && +value !== +arg;
      if (value === null) return false;
      if (op === 'lt') return value < arg;
      if (op === 'lte') return value <= arg;
      if (op === 'gt') return value > arg;
      if (op === 'gte') return value >= arg;
      throw new Error(`op ${op}`);
    });
  });
}

function apply(row: Row, data: Row) {
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === 'object' && 'increment' in v) row[k] = (row[k] ?? 0) + v.increment;
    else row[k] = v;
  }
  row.updatedAt = T0;
}

function table(prefix: string, rows: Row[], defaults: Row = {}) {
  let n = 0;
  return {
    rows,
    create: async ({ data }: any) => {
      const row = { id: `${prefix}${++n}`, createdAt: T0, updatedAt: T0, ...defaults, ...data };
      rows.push(row);
      return { ...row };
    },
    findFirst: async ({ where, orderBy }: any = {}) => {
      const hits = rows.filter((r) => matches(r, where));
      if (orderBy?.reviewDueAt) hits.sort((a, b) => +a.reviewDueAt - +b.reviewDueAt);
      return hits[0] ? { ...hits[0] } : null;
    },
    findMany: async ({ where, orderBy, take }: any = {}) => {
      const hits = rows.filter((r) => matches(r, where));
      if (orderBy?.createdAt) hits.reverse();
      if (orderBy?.reviewDueAt) hits.sort((a, b) => +(a.reviewDueAt ?? 0) - +(b.reviewDueAt ?? 0));
      return hits.slice(0, take ?? hits.length).map((r) => ({ ...r }));
    },
    count: async ({ where }: any = {}) => rows.filter((r) => matches(r, where)).length,
    updateMany: async ({ where, data }: any) => {
      const hits = rows.filter((r) => matches(r, where));
      hits.forEach((r) => apply(r, data));
      return { count: hits.length };
    },
    deleteMany: async ({ where }: any) => {
      const hits = rows.filter((r) => matches(r, where));
      for (const r of hits) rows.splice(rows.indexOf(r), 1);
      return { count: hits.length };
    },
  };
}

function makeDb() {
  const goals: Row[] = [];
  const watches: Row[] = [];
  const db: any = {
    agentGoal: table('g', goals, { status: 'active', reviewsOnDay: 0, reviewState: 'ok', reviewDay: null, reviewReason: null, lastReviewAt: null, lastReviewNote: null }),
    agentWatch: table('w', watches, { state: 'ok', consecutiveErrors: 0, goalId: null, managedBy: null }),
  };
  // Writes made inside a failed transaction are rolled back.
  db.$transaction = async (fn: (tx: any) => Promise<unknown>) => {
    const snapshot = [goals.map((r) => ({ ...r })), watches.map((r) => ({ ...r }))];
    try {
      return await fn(db);
    } catch (err) {
      goals.splice(0, goals.length, ...snapshot[0]);
      watches.splice(0, watches.length, ...snapshot[1]);
      throw err;
    }
  };
  return { db, goals, watches };
}

const spec = { schedule: { cron: '*/15 * * * *', timezone: 'UTC' }, notify: { channels: [{ type: 'me' }] } };
const watchInput = (name: string) => ({ name, sentence: `${name} sentence`, spec, nextRunAt: at(60_000), linkOrigin: 'https://admin.example' });
const goalInput = (over: Record<string, unknown> = {}) => ({
  ownerId: 'u1',
  conversationId: 'c1',
  text: 'Look after my live pages',
  now: T0,
  watchLimit: 50,
  ...over,
});

beforeEach(() => {
  h.entries.length = 0;
  h.invalidated = 0;
});

describe('GoalRepository', () => {
  it('creates the goal and its agent-managed watches together, first review 24 h later', async () => {
    const { db, watches } = makeDb();
    const repo = new GoalRepository(db);
    const { goal, watches: created } = await repo.create(goalInput(), [watchInput('Pages load'), { ...watchInput('Events'), eventCursor: 41n }]);
    expect(goal).toMatchObject({
      ownerId: 'u1',
      conversationId: 'c1',
      text: 'Look after my live pages',
      status: 'active',
      reviewDueAt: at(REVIEW_INTERVAL_MS).toISOString(),
      reviewReason: 'daily',
      lastReviewAt: null,
      lastReviewNote: null,
      reviewState: 'ok',
    });
    expect(REVIEW_INTERVAL_MS).toBe(24 * 3600_000);
    expect(created.map((w) => [w.name, w.goalId, w.managedBy, w.ownerId])).toEqual([
      ['Pages load', goal.id, 'agent', 'u1'],
      ['Events', goal.id, 'agent', 'u1'],
    ]);
    expect(watches[1].eventCursor).toBe(41n);
    expect(h.invalidated).toBe(1);
    expect(h.entries.map((e) => [e.action, e.entityType, e.entityLabel])).toEqual([
      ['goal.created', 'goal', 'Look after my live pages'],
      ['watch.created', 'watch', 'Pages load'],
      ['watch.created', 'watch', 'Events'],
    ]);
  });

  it('fails whole when the watches would pass the watch limit', async () => {
    const { db, goals, watches } = makeDb();
    watches.push({ id: 'old', state: 'ok' });
    const repo = new GoalRepository(db);
    await expect(repo.create(goalInput({ watchLimit: 2 }), [watchInput('A'), watchInput('B')])).rejects.toThrow(GoalLimitError);
    await expect(repo.create(goalInput({ watchLimit: 2 }), [watchInput('A'), watchInput('B')])).rejects.toThrow('2 watches');
    expect(goals).toHaveLength(0);
    expect(watches).toHaveLength(1);
    expect(h.entries).toEqual([]);
  });

  it(`allows ${GOAL_LIMIT} active goals per store`, async () => {
    const { db, goals } = makeDb();
    for (let i = 0; i < GOAL_LIMIT - 1; i++) goals.push({ id: `old${i}`, status: 'active' });
    goals.push({ id: 'paused', status: 'paused' });
    const repo = new GoalRepository(db);
    await expect(repo.create(goalInput(), [watchInput('A')])).resolves.toBeTruthy();
    await expect(repo.create(goalInput(), [watchInput('B')])).rejects.toThrow(`${GOAL_LIMIT} active goals`);
  });

  it('lists goals by owner and status, newest first', async () => {
    const { db } = makeDb();
    const repo = new GoalRepository(db);
    await repo.create(goalInput({ ownerId: 'u1', text: 'One' }), [watchInput('A')]);
    await repo.create(goalInput({ ownerId: 'u2', text: 'Two' }), [watchInput('B')]);
    expect((await repo.list({})).map((g) => g.text)).toEqual(['Two', 'One']);
    expect((await repo.list({ ownerId: 'u1' })).map((g) => g.text)).toEqual(['One']);
    expect(await repo.list({ status: 'paused' })).toEqual([]);
  });

  it('marks a triggered review due at most 4 times per site day', async () => {
    const { db } = makeDb();
    const repo = new GoalRepository(db);
    const { goal } = await repo.create(goalInput(), [watchInput('A')]);
    expect(REVIEWS_PER_GOAL_PER_DAY).toBe(4);
    for (let i = 0; i < 4; i++) {
      expect(await repo.markReviewDue(goal.id, 'errors', at(i * 7200_000), '2026-12-03')).toBe(true);
      const claimed = await repo.claimDueReview(at(i * 7200_000));
      expect(claimed).toMatchObject({ id: goal.id, reviewReason: 'errors' });
      await repo.finishReview(goal.id, { at: at(i * 7200_000 + 1000), note: 'Checked.', state: 'ok' });
    }
    expect(await repo.markReviewDue(goal.id, 'errors', at(10 * 3600_000), '2026-12-03')).toBe(false);
    expect(await repo.markReviewDue(goal.id, 'alerts', at(20 * 3600_000), '2026-12-04')).toBe(true);
  });

  it('a triggered review waits until an hour after the last review', async () => {
    const { db } = makeDb();
    const repo = new GoalRepository(db);
    const { goal } = await repo.create(goalInput(), [watchInput('A')]);
    await repo.finishReview(goal.id, { at: T0, note: 'Checked.', state: 'ok' });
    expect(MIN_TRIGGERED_REVIEW_GAP_MS).toBe(3600_000);
    expect(await repo.markReviewDue(goal.id, 'errors', at(3600_000 - 1), '2026-12-03')).toBe(false);
    expect(await repo.markReviewDue(goal.id, 'errors', at(3600_000), '2026-12-03')).toBe(true);
  });

  it('lists paused goals due for an access check, oldest check first, at most the limit', async () => {
    const { db, goals } = makeDb();
    const repo = new GoalRepository(db);
    for (const text of ['A', 'B', 'C']) await repo.create(goalInput({ text }), [watchInput(text)]);
    const [a, b, c] = goals;
    for (const g of [a, b]) await repo.setStatus(g!.id, 'paused');
    a!.reviewDueAt = at(10_000);
    b!.reviewDueAt = at(5_000);
    expect((await repo.pausedForAccessCheck(at(20_000), 50)).map((g) => g.text)).toEqual(['B', 'A']);
    expect((await repo.pausedForAccessCheck(at(20_000), 1)).map((g) => g.text)).toEqual(['B']);
    expect((await repo.pausedForAccessCheck(at(7_000), 50)).map((g) => g.text)).toEqual(['B']);
    expect(await repo.deferAccessCheck(b!.id, at(3600_000))).toBe(true);
    expect((await repo.pausedForAccessCheck(at(20_000), 50)).map((g) => g.text)).toEqual(['A']);
    expect(await repo.deferAccessCheck(c!.id, at(3600_000))).toBe(false);
  });

  it('resumes a paused goal with a review due now, within the active goal limit', async () => {
    const { db, goals } = makeDb();
    const repo = new GoalRepository(db);
    const { goal } = await repo.create(goalInput(), [watchInput('A')]);
    await repo.setStatus(goal.id, 'paused');
    expect(await repo.resume(goal.id, at(1000))).toMatchObject({ id: goal.id, status: 'active', reviewDueAt: at(1000).toISOString(), reviewReason: 'resumed' });
    expect(await repo.resume(goal.id, at(2000))).toBeNull();
    await repo.setStatus(goal.id, 'paused');
    for (let i = 0; i < GOAL_LIMIT; i++) goals.push({ id: `x${i}`, status: 'active', ownerId: 'u2', text: 'x', createdAt: T0 });
    expect(await repo.resume(goal.id, at(3000))).toBe('limit');
    expect((await repo.get(goal.id))!.status).toBe('paused');
  });

  it('does not mark a review that is already due, and claims each due review once', async () => {
    const { db } = makeDb();
    const repo = new GoalRepository(db);
    const { goal } = await repo.create(goalInput(), [watchInput('A')]);
    expect(await repo.markReviewDue(goal.id, 'paused', T0, '2026-12-03')).toBe(true);
    expect(await repo.markReviewDue(goal.id, 'errors', T0, '2026-12-03')).toBe(false);
    expect(await repo.claimDueReview(T0)).toMatchObject({ id: goal.id, reviewReason: 'paused' });
    expect(await repo.claimDueReview(T0)).toBeNull();
    expect((await repo.get(goal.id))!.reviewDueAt).toBe(at(15 * 60_000).toISOString());
  });

  it('finishing a review stores the note and schedules the daily review', async () => {
    const { db } = makeDb();
    const repo = new GoalRepository(db);
    const { goal } = await repo.create(goalInput(), [watchInput('A')]);
    const done = await repo.finishReview(goal.id, { at: T0, note: 'All good.', state: 'ok' });
    expect(done).toMatchObject({
      lastReviewAt: T0.toISOString(),
      lastReviewNote: 'All good.',
      reviewState: 'ok',
      reviewReason: 'daily',
      reviewDueAt: at(REVIEW_INTERVAL_MS).toISOString(),
    });
    const failed = await repo.finishReview(goal.id, { at: T0, state: 'no_model' });
    expect(failed).toMatchObject({ lastReviewNote: 'All good.', reviewState: 'no_model' });
  });

  it('a paused goal is not marked for review and does not count toward the limit', async () => {
    const { db } = makeDb();
    const repo = new GoalRepository(db);
    const { goal } = await repo.create(goalInput(), [watchInput('A')]);
    expect(await repo.setStatus(goal.id, 'paused')).toBe(true);
    expect(await repo.markReviewDue(goal.id, 'errors', T0, '2026-12-03')).toBe(false);
    expect(await repo.list({ status: 'active' })).toEqual([]);
    expect(await repo.setStatus('missing', 'paused')).toBe(false);
  });

  it('removes the goal with its watches', async () => {
    const { db, goals, watches } = makeDb();
    const repo = new GoalRepository(db);
    const { goal } = await repo.create(goalInput(), [watchInput('A'), watchInput('B')]);
    watches.push({ id: 'other', goalId: null, name: 'Other' });
    h.entries.length = 0;
    expect(await repo.remove(goal.id)).toBe(true);
    expect(goals).toHaveLength(0);
    expect(watches.map((w) => w.id)).toEqual(['other']);
    expect(h.entries.map((e) => [e.action, e.entityLabel])).toEqual([
      ['watch.deleted', 'A'],
      ['watch.deleted', 'B'],
      ['goal.deleted', 'Look after my live pages'],
    ]);
    expect(await repo.remove(goal.id)).toBe(false);
  });
});
