import { describe, it, expect, vi } from 'vitest';
import { MemoryCacheAdapter, setCache } from '@/lib/adapters/cache';
import { getAuditActor, runWithContext } from '@/lib/tenant/context';
const built = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('@/lib/agent/tools', () => ({
  buildAgentTools: async (input: Record<string, unknown>) => {
    built.push(input);
    return [];
  },
}));
vi.mock('@/lib/policy/visible-funnels', () => ({ resolveVisibleFunnels: async () => ({ all: true }) }));

import { AGENT_TICK_BUDGET_MS, AGENT_TICK_HARD_LIMIT_MS, BUDGET_NOTICE_SUBJECT, catchUpEventWatches, claimSuggestionDay, makeGoalReviewDeps, makeWatchRunDeps, runAgentWatchesSweep, runAgentWatchesTick, WATCH_SWEEP, watchAttemptLog } from './run-agent-watches';
import type { WatchOutcome, WatchView } from '@/lib/agent/watches/types';

const T0 = new Date('2026-12-02T10:00:00Z');

const dispatched = vi.hoisted(() => [] as Array<{ subject: string; recipients: string[] }>);
let siteTimezone = 'UTC';
vi.mock('@/lib/config/keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/config/keys')>()),
  getSiteTimezone: async () => siteTimezone,
}));
vi.mock('@/lib/services/notification-dispatcher', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/services/notification-dispatcher')>()),
  dispatchToChannel: async (channel: { recipients: string[] }, msg: { subject: string }) => {
    dispatched.push({ subject: msg.subject, recipients: channel.recipients });
    return { channel: 'email', status: 'sent' };
  },
}));
vi.mock('@/lib/notifications/personal-channel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/notifications/personal-channel')>()),
  getPersonalChannels: async (ids: string[]) => new Map(ids.filter((id) => id === 'u1').map((id) => [id, { type: 'email', address: 'admin@example.com' }])),
}));
vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db')>()),
  getBasePrisma: () => ({
    role: { findFirst: async () => ({ id: 'admin' }) },
    membership: { findMany: async () => [{ userId: 'u1' }, { userId: 'u2' }] },
    user: { findMany: async () => [{ id: 'u1' }, { id: 'u2' }] },
  }),
}));

function pool(count: number) {
  const due = Array.from({ length: count }, (_, i) => ({ id: `w${i + 1}` }) as WatchView);
  return {
    due,
    claimDue: vi.fn(async (_now: Date, limit: number, _lockMs: number) => due.splice(0, limit)),
  };
}

describe('runAgentWatchesSweep', () => {
  it('uses the plan limits', () => {
    expect(WATCH_SWEEP).toEqual({ maxWatches: 50, concurrency: 2, lockMs: 10 * 60_000, claimBudgetMs: 60_000, toolTimeoutMs: 20_000 });
  });

  it('claims at most 50', async () => {
    const repo = pool(60);
    let inFlight = 0;
    let maxInFlight = 0;
    const outcomes: WatchOutcome[] = ['alert', 'ok', 'skipped'];
    let n = 0;
    const run = vi.fn(async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight--;
      return { outcome: outcomes[n++ % 3] } as any;
    });
    const out = await runAgentWatchesSweep({ repository: repo, run, clock: () => T0.getTime() }, T0);
    expect(out.claimed).toBe(50);
    expect(out.ran).toBe(50);
    expect(run).toHaveBeenCalledTimes(50);
    expect(repo.due).toHaveLength(10);
    expect(maxInFlight).toBeLessThanOrEqual(2);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(repo.claimDue.mock.calls.every((c) => c[1] <= 2 && c[2] === 10 * 60_000)).toBe(true);
    expect(out.outcomes).toEqual({ ok: 17, alert: 17, recovered: 0, error: 0, skipped: 16, paused: 0 });
  });

  it('stops claiming after the time budget', async () => {
    const repo = pool(40);
    let now = T0.getTime();
    const run = vi.fn(async () => {
      now += 10_000;
      return { outcome: 'ok' } as any;
    });
    const out = await runAgentWatchesSweep({ repository: repo, run, clock: () => now }, T0);
    expect(out.claimed).toBeLessThan(40);
    expect(out.claimed).toBe(run.mock.calls.length);
    expect(repo.claimDue.mock.calls.length).toBeGreaterThan(0);
    const lastClaimAt = repo.claimDue.mock.calls.at(-1)![0].getTime();
    expect(lastClaimAt - T0.getTime()).toBeLessThan(60_000);
  });

  it('runs each watch as the watch actor of its owner', async () => {
    const repo = { claimDue: vi.fn(async () => (repo.claimDue.mock.calls.length > 1 ? [] : [{ id: 'w1', ownerId: 'u9' } as WatchView])) };
    let actor: unknown;
    const run = vi.fn(async () => {
      actor = getAuditActor();
      return { outcome: 'ok' } as any;
    });
    await runAgentWatchesSweep({ repository: repo, run, clock: () => T0.getTime() }, T0);
    expect(actor).toEqual({ kind: 'watch', userId: 'u9' });
  });

  it('keeps going when one run throws', async () => {
    const repo = pool(3);
    const run = vi.fn(async (w: WatchView) => {
      if (w.id === 'w2') throw new Error('db down');
      return w.id === 'w3' ? null : ({ outcome: 'ok' } as any);
    });
    const out = await runAgentWatchesSweep({ repository: repo, run, clock: () => T0.getTime() }, T0);
    expect(out.claimed).toBe(3);
    expect(out.ran).toBe(1);
    expect(out.outcomes.ok).toBe(1);
  });

  it('marks event watches with unread entries due before claiming, on each tick', async () => {
    const order: string[] = [];
    const repo = {
      claimDue: vi.fn(async (_now: Date, _limit: number, _lockMs: number, ids?: string[]) => {
        order.push(`claim:${ids ?? 'all'}`);
        return [];
      }),
    };
    const catchUp = vi.fn(async (now: Date) => {
      order.push(`catchUp:${now.toISOString()}`);
      return 2;
    });
    const out = await runAgentWatchesSweep({ repository: repo, run: vi.fn(), clock: () => T0.getTime(), catchUp }, T0);
    expect(order).toEqual([`catchUp:${T0.toISOString()}`, 'claim:all']);
    expect(out.markedDue).toBe(2);
  });

  it('still claims when the catch-up fails', async () => {
    const repo = pool(1);
    const catchUp = vi.fn(async () => {
      throw new Error('db down');
    });
    const out = await runAgentWatchesSweep({ repository: repo, run: vi.fn(async () => ({ outcome: 'ok' }) as any), clock: () => T0.getTime(), catchUp }, T0);
    expect(out.ran).toBe(1);
    expect(out.markedDue).toBe(0);
  });

  it('limited to ids: no catch-up, claims only those, within the given budget', async () => {
    let now = T0.getTime();
    const repo = { claimDue: vi.fn(async (_n: Date, _l: number, _m: number, _ids?: string[]) => [{ id: 'w1', ownerId: 'u1' } as WatchView]) };
    const catchUp = vi.fn(async () => 0);
    const run = vi.fn(async () => {
      now += 4000;
      return { outcome: 'alert' } as any;
    });
    const out = await runAgentWatchesSweep({ repository: repo, run, clock: () => now, catchUp }, T0, { ids: ['w1'], claimBudgetMs: 10_000 });
    expect(catchUp).not.toHaveBeenCalled();
    expect(repo.claimDue.mock.calls.every((c) => c[3]?.join() === 'w1')).toBe(true);
    expect(out.claimed).toBe(3);
  });

  it('claims with the given lock and starts no claim after the deadline', async () => {
    let now = T0.getTime();
    const repo = { claimDue: vi.fn(async (_n: Date, _l: number, _m: number, _ids?: string[]) => [{ id: 'w1', ownerId: 'u1' } as WatchView]) };
    const run = vi.fn(async () => {
      now += 4000;
      return { outcome: 'ok' } as any;
    });
    const out = await runAgentWatchesSweep({ repository: repo, run, clock: () => now }, T0, {
      ids: ['w1'],
      lockMs: 60_000,
      deadline: T0.getTime() + 6000,
    });
    expect(out.claimed).toBe(2);
    expect(repo.claimDue.mock.calls.every((c) => c[2] === 60_000)).toBe(true);
  });
});

describe('catchUpEventWatches', () => {
  const trigger = { id: 'w1', actions: ['page.deleted'], entityType: null, entityIds: null, fast: true };

  it('costs one cached read and no query for a tenant without event watches', async () => {
    setCache(new MemoryCacheAdapter());
    const repository = { eventTriggers: vi.fn(async () => []), pendingEventWatchIds: vi.fn(), markDue: vi.fn() };
    expect(await catchUpEventWatches(repository, 't1', T0)).toBe(0);
    expect(await catchUpEventWatches(repository, 't1', T0)).toBe(0);
    expect(repository.eventTriggers).toHaveBeenCalledTimes(1);
    expect(repository.pendingEventWatchIds).not.toHaveBeenCalled();
    expect(repository.markDue).not.toHaveBeenCalled();
  });

  it('marks the watches with unread matching entries due', async () => {
    setCache(new MemoryCacheAdapter());
    const repository = {
      eventTriggers: vi.fn(async () => [trigger, { ...trigger, id: 'w2' }]),
      pendingEventWatchIds: vi.fn(async () => ['w2']),
      markDue: vi.fn(async (ids: string[]) => ids.length),
    };
    expect(await catchUpEventWatches(repository, 't1', T0)).toBe(1);
    expect(repository.pendingEventWatchIds).toHaveBeenCalledWith('t1', [trigger, { ...trigger, id: 'w2' }]);
    expect(repository.markDue).toHaveBeenCalledWith(['w2'], T0);
  });
});

describe('watchAttemptLog', () => {
  it('keeps the last hour of run attempts per watch in the cache', async () => {
    setCache(new MemoryCacheAdapter());
    const t = (min: number) => new Date(Date.UTC(2026, 11, 2, 10, min));
    await watchAttemptLog.record('w1', t(0));
    await watchAttemptLog.record('w1', t(30));
    await watchAttemptLog.record('w2', t(31));
    await watchAttemptLog.record('w1', t(61));
    expect(await watchAttemptLog.since('w1', t(0))).toEqual([t(30), t(61)]);
    expect(await watchAttemptLog.since('w2', t(0))).toEqual([t(31)]);
  });
});

describe('makeWatchRunDeps budget notice', () => {
  it('notifies tenant admins through their own method, at most once per site-timezone day', async () => {
    setCache(new MemoryCacheAdapter());
    dispatched.length = 0;
    const deps = runWithContext({ tenantId: 't-budget' }, () => makeWatchRunDeps({} as any, 't-budget'));
    expect(deps.llm).toBeDefined();
    await Promise.all([deps.notifyBudgetExhausted!(), deps.notifyBudgetExhausted!()]);
    await deps.notifyBudgetExhausted!();
    const other = runWithContext({ tenantId: 't-budget' }, () => makeWatchRunDeps({} as any, 't-budget'));
    await other.notifyBudgetExhausted!();
    expect(dispatched).toEqual([{ subject: BUDGET_NOTICE_SUBJECT, recipients: ['admin@example.com'] }]);
    siteTimezone = 'Pacific/Kiritimati';
    const tomorrowThere = new Intl.DateTimeFormat('en-CA', { timeZone: siteTimezone }).format(new Date());
    const todayUtc = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC' }).format(new Date());
    await deps.notifyBudgetExhausted!();
    expect(dispatched).toHaveLength(tomorrowThere === todayUtc ? 1 : 2);
    siteTimezone = 'UTC';
  });
});

describe('makeWatchRunDeps tools', () => {
  it('gives scheduled runs no watch tools', async () => {
    built.length = 0;
    const deps = makeWatchRunDeps({} as any, 't1');
    const principal = { kind: 'user', userId: 'u1', tenantId: 't1', permissions: { has: () => true } } as any;
    await deps.toolsFor(principal);
    expect(built).toHaveLength(1);
    expect(built[0]).toMatchObject({ watchTools: false });
  });
});

describe('runAgentWatchesTick', () => {
  it('runs the watch sweep, then the review sweep with the tick deadline', async () => {
    const order: string[] = [];
    const watches = vi.fn(async () => {
      order.push('watches');
      return { claimed: 2, ran: 2, outcomes: {} as Record<WatchOutcome, number>, markedDue: 0 };
    });
    const reviews = vi.fn(async (_deadline: number) => {
      order.push('reviews');
      return { reviewed: 1 };
    });
    const startedAt = Date.now();
    const result = await runAgentWatchesTick({ startedAt }, { watches, reviews });
    expect(order).toEqual(['watches', 'reviews']);
    expect(AGENT_TICK_BUDGET_MS).toBe(4 * 60_000);
    expect(reviews.mock.calls[0]![0]).toBeGreaterThanOrEqual(startedAt + AGENT_TICK_BUDGET_MS);
    expect(reviews.mock.calls[0]![0]).toBeLessThanOrEqual(Date.now() + AGENT_TICK_BUDGET_MS);
    expect(result).toMatchObject({ claimed: 2, reviewed: 1 });
  });

  it('still reviews when the watch sweep fails', async () => {
    const reviews = vi.fn(async () => ({ reviewed: 0 }));
    const result = await runAgentWatchesTick({ startedAt: T0.getTime() }, { watches: async () => { throw new Error('db'); }, reviews });
    expect(reviews).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ claimed: 0, reviewed: 0 });
  });
});

describe('runAgentWatchesTick suggestions', () => {
  const watches = async () => ({ claimed: 0, ran: 0, outcomes: {} as Record<WatchOutcome, number>, markedDue: 0 });

  it('refreshes the uncovered pages suggestion after the reviews', async () => {
    const order: string[] = [];
    const reviews = vi.fn(async () => {
      order.push('reviews');
      return { reviewed: 0 };
    });
    const suggestions = vi.fn(async () => {
      order.push('suggestions');
      return { ran: true, count: 3 };
    });
    const result = await runAgentWatchesTick({ startedAt: Date.now() }, { watches, reviews, suggestions });
    expect(order).toEqual(['reviews', 'suggestions']);
    expect(result).toMatchObject({ suggested: 3 });
  });

  it('is best effort: a failure does not fail the tick', async () => {
    const result = await runAgentWatchesTick(
      { startedAt: Date.now() },
      { watches, reviews: async () => ({ reviewed: 1 }), suggestions: async () => { throw new Error('db'); } },
    );
    expect(result).toMatchObject({ reviewed: 1, suggested: 0 });
  });

  it('runs the memory pass last, with the tick deadline, and survives its failure', async () => {
    const order: string[] = [];
    const reviews = vi.fn(async () => (order.push('reviews'), { reviewed: 0 }));
    const suggestions = vi.fn(async () => (order.push('suggestions'), { ran: false, count: 0 }));
    const memory = vi.fn(async (_deadline: number) => (order.push('memory'), { ran: 2, skipped: 0 }));
    const startedAt = Date.now();
    const result = await runAgentWatchesTick({ startedAt }, { watches, reviews, suggestions, memory });
    expect(order).toEqual(['reviews', 'suggestions', 'memory']);
    expect(memory.mock.calls[0]![0]).toBeGreaterThanOrEqual(startedAt + AGENT_TICK_BUDGET_MS);
    expect(result).toMatchObject({ memoryPasses: 2 });

    const failing = await runAgentWatchesTick({ startedAt }, { watches, reviews, memory: async () => { throw new Error('db'); } });
    expect(failing).toMatchObject({ memoryPasses: 0 });

    const late = vi.fn(async () => ({ ran: 1, skipped: 0 }));
    await runAgentWatchesTick({ startedAt: Date.now() - AGENT_TICK_HARD_LIMIT_MS - 1 }, { watches, reviews, memory: late });
    expect(late).not.toHaveBeenCalled();
  });

  it('a tick whose earlier sweeps took 6 minutes still gives the agent its budget, within the hard limit', async () => {
    const reviews = vi.fn(async () => ({ reviewed: 0 }));
    const memory = vi.fn(async (_deadline: number) => ({ ran: 1, skipped: 0 }));
    const before = Date.now();
    await runAgentWatchesTick({ startedAt: before - 6 * 60_000 }, { watches, reviews, memory });
    const deadline = memory.mock.calls[0]![0];
    expect(deadline).toBeGreaterThanOrEqual(before + AGENT_TICK_BUDGET_MS);
    expect(deadline).toBeLessThanOrEqual(Date.now() + AGENT_TICK_BUDGET_MS);

    const nearLimit = vi.fn(async (_deadline: number) => ({ ran: 1, skipped: 0 }));
    const tickStart = Date.now() - 12 * 60_000;
    await runAgentWatchesTick({ startedAt: tickStart }, { watches, reviews, memory: nearLimit });
    expect(nearLimit).toHaveBeenCalledWith(tickStart + AGENT_TICK_HARD_LIMIT_MS);
  });

  it('is skipped once the tick deadline has passed', async () => {
    const suggestions = vi.fn(async () => ({ ran: true, count: 1 }));
    await runAgentWatchesTick({ startedAt: Date.now() - AGENT_TICK_HARD_LIMIT_MS - 1 }, { watches, reviews: async () => ({ reviewed: 0 }), suggestions });
    expect(suggestions).not.toHaveBeenCalled();
  });

  it('skips the day claim when the cache fails', async () => {
    setCache({ acquireLock: async () => { throw new Error('kv down'); } } as any);
    expect(await claimSuggestionDay('t1', '2026-12-03')).toBe(false);
    setCache(new MemoryCacheAdapter());
  });

  it('claims a site day once per tenant', async () => {
    setCache(new MemoryCacheAdapter());
    expect(await claimSuggestionDay('t1', '2026-12-03')).toBe(true);
    expect(await claimSuggestionDay('t1', '2026-12-03')).toBe(false);
    expect(await claimSuggestionDay('t2', '2026-12-03')).toBe(true);
    expect(await claimSuggestionDay('t1', '2026-12-04')).toBe(true);
  });
});

describe('makeGoalReviewDeps tools', () => {
  it('gives reviews the watch tools, tied to the goal conversation', async () => {
    built.length = 0;
    const deps = makeGoalReviewDeps('t1');
    const principal = { kind: 'user', userId: 'u1', tenantId: 't1', permissions: { has: () => true } } as any;
    await deps.buildTools({ principal, visible: { all: false, funnelIds: ['f1'] }, conversationId: 'c1' });
    expect(built).toHaveLength(1);
    expect(built[0]).toMatchObject({ watchTools: true, conversationId: 'c1', visible: { all: false, funnelIds: ['f1'] } });
  });
});
