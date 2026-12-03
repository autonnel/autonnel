import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
vi.mock('@/lib/agent/tools', () => ({ buildAgentTools: async () => [] }));
import { MemoryCacheAdapter, setCache } from '@/lib/adapters/cache';
import { cachedEventTriggers, eventTriggersOf, type EventWatchTrigger } from '@/lib/agent/watches/event-index';
import { getRequestDb, runWithRequestDb } from '@/lib/db';
import { beginRequestAudit, getCurrentTenantId, runWithContext } from '@/lib/tenant/context';
import type { AuditActor } from '@/lib/audit/types';
import { dispatchEventWatches, EVENT_DISPATCH_DEADLINE_MS, EVENT_DISPATCH_DELAY_MS, type EventDispatchDeps } from './event-watch-dispatch';
import { catchUpEventWatches, runAgentWatchesSweep } from './run-agent-watches';
import type { WatchView } from '@/lib/agent/watches/types';

const T0 = new Date('2026-12-02T10:00:00Z');
const session: AuditActor = { kind: 'session', userId: 'u1' };
const pageDeleted = { action: 'page.deleted', entityType: 'page', entityId: 'p1' };
const trigger = (id: string, actions: string[], extra: Partial<EventWatchTrigger> = {}): EventWatchTrigger => ({
  id,
  actions,
  entityType: null,
  entityIds: null,
  fast: true,
  ...extra,
});

function inRequest<T>(fn: () => T, actor: AuditActor = session) {
  const deferred: Promise<unknown>[] = [];
  const defer = (p: Promise<unknown>) => void deferred.push(p);
  const result = runWithContext({ tenantId: 't1', principal: null }, () => {
    beginRequestAudit({ actor, defer });
    return fn();
  });
  return { result, deferred, defer };
}

function makeDeps(triggers: EventWatchTrigger[]) {
  const runs: Array<{ tenantId: string; ids: string[]; at: number }> = [];
  const plans: Array<{ due: string[]; immediate: string[]; deadline: number }> = [];
  const deps: EventDispatchDeps = {
    triggers: vi.fn(async () => triggers),
    run: vi.fn(async (tenantId: string, plan) => {
      plans.push(plan);
      runs.push({ tenantId, ids: plan.immediate, at: Date.now() - T0.getTime() });
    }),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    clock: Date.now,
  };
  return { deps, runs, plans };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  setCache(new MemoryCacheAdapter());
});
afterEach(() => {
  vi.useRealTimers();
});

describe('dispatchEventWatches', () => {
  it('runs the matching watches after the delay, with no cron tick, in the tenant and under the request defer', async () => {
    const { deps, runs } = makeDeps([trigger('w1', ['page.deleted']), trigger('w2', ['funnel.deleted'])]);
    const { result, deferred } = inRequest(() => dispatchEventWatches('t1', pageDeleted, deps));
    expect(deferred).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(EVENT_DISPATCH_DELAY_MS - 1);
    expect(runs).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await result;
    expect(runs).toEqual([{ tenantId: 't1', ids: ['w1'], at: EVENT_DISPATCH_DELAY_MS }]);
  });

  it('marks slow watches (tier B or C, more than 2 observe steps) due without running them, with a deadline from the first entry', async () => {
    const { deps, plans } = makeDeps([
      trigger('fast', ['page.deleted']),
      trigger('slow', ['page.deleted'], { fast: false }),
    ]);
    const { result } = inRequest(() => dispatchEventWatches('t1', pageDeleted, deps));
    await vi.advanceTimersByTimeAsync(EVENT_DISPATCH_DELAY_MS);
    await result;
    expect(plans).toEqual([{ due: ['fast', 'slow'], immediate: ['fast'], deadline: T0.getTime() + EVENT_DISPATCH_DEADLINE_MS }]);
  });

  it('a watch that explains its alerts is never run on the immediate path, only marked due', async () => {
    const spec = (explain: boolean) => ({
      trigger: { events: { actions: ['page.deleted'] } },
      observe: [],
      judge: { tier: 'A', rule: { cmp: '>', left: { num: 1 }, right: { num: 0 } } },
      notify: { channels: [{ type: 'me' }], ...(explain ? { explain: true } : {}) },
      cooldownMinutes: 60,
    });
    const triggers = eventTriggersOf([{ id: 'plain', spec: spec(false) }, { id: 'explained', spec: spec(true) }]);
    expect(triggers.map((t) => [t.id, t.fast])).toEqual([['plain', true], ['explained', false]]);
    const { deps, plans } = makeDeps(triggers);
    const { result } = inRequest(() => dispatchEventWatches('t1', pageDeleted, deps));
    await vi.advanceTimersByTimeAsync(EVENT_DISPATCH_DELAY_MS);
    await result;
    expect(plans[0]).toMatchObject({ due: ['plain', 'explained'], immediate: ['plain'] });
  });

  it('does nothing beyond the cached lookup when the tenant has no event watches', async () => {
    const load = vi.fn(async () => [] as EventWatchTrigger[]);
    const { deps, runs } = makeDeps([]);
    deps.triggers = (tenantId) => cachedEventTriggers(tenantId, load);
    const sleep = vi.spyOn(deps, 'sleep');
    for (let i = 0; i < 3; i++) await inRequest(() => dispatchEventWatches('t1', pageDeleted, deps)).result;
    expect(load).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(runs).toEqual([]);
  });

  it('skips watches whose action, entity type or entity ids do not match', async () => {
    const { deps, runs } = makeDeps([
      trigger('w1', ['page.unpublished']),
      trigger('w2', ['page.deleted'], { entityType: 'funnel' }),
      trigger('w3', ['page.deleted'], { entityIds: ['p9'] }),
      trigger('w4', ['page.deleted'], { entityType: 'page', entityIds: ['p1'] }),
    ]);
    const { result } = inRequest(() => dispatchEventWatches('t1', pageDeleted, deps));
    await vi.advanceTimersByTimeAsync(EVENT_DISPATCH_DELAY_MS);
    await result;
    expect(runs.map((r) => r.ids)).toEqual([['w4']]);
  });

  it('leaves entries of cron ticks, CLI commands and watch runs to the next tick', async () => {
    for (const kind of ['cron', 'cli', 'watch'] as const) {
      const { deps } = makeDeps([trigger('w1', ['page.deleted'])]);
      const { result } = inRequest(() => dispatchEventWatches('t1', pageDeleted, deps), { kind });
      expect(result).toBeUndefined();
      expect(deps.triggers).not.toHaveBeenCalled();
    }
  });

  it('folds the entries of one request into one dispatch, after the last one is past the lag', async () => {
    const { deps, runs } = makeDeps([trigger('w1', ['page.unpublished']), trigger('w2', ['page.*', 'page.unpublished'])]);
    const { defer } = inRequest(() => undefined);
    const inSameRequest = (entityId: string) =>
      runWithContext({ tenantId: 't1', principal: null }, () => {
        beginRequestAudit({ actor: session, defer });
        return dispatchEventWatches('t1', { action: 'page.unpublished', entityType: 'page', entityId }, deps);
      });
    const first = inSameRequest('p1');
    await vi.advanceTimersByTimeAsync(1000);
    const second = inSameRequest('p2');
    await vi.advanceTimersByTimeAsync(EVENT_DISPATCH_DELAY_MS + 1000);
    await Promise.all([first, second]);
    expect(runs).toEqual([{ tenantId: 't1', ids: ['w1', 'w2'], at: 1000 + EVENT_DISPATCH_DELAY_MS }]);
  });

  it('starts a new dispatch when folding would wait past the cap, and never shares one across requests', async () => {
    const { deps, runs } = makeDeps([trigger('w1', ['page.deleted'])]);
    const { defer } = inRequest(() => undefined);
    const inRequestWith = (d: (p: Promise<unknown>) => void) =>
      runWithContext({ tenantId: 't1', principal: null }, () => {
        beginRequestAudit({ actor: session, defer: d });
        return dispatchEventWatches('t1', pageDeleted, deps);
      });
    const a = inRequestWith(defer);
    await vi.advanceTimersByTimeAsync(4000);
    const b = inRequestWith(defer);
    const c = inRequest(() => dispatchEventWatches('t1', pageDeleted, deps)).result;
    await vi.advanceTimersByTimeAsync(20_000);
    await Promise.all([a, b, c]);
    expect(runs.map((r) => r.at)).toEqual([EVENT_DISPATCH_DELAY_MS, 4000 + EVENT_DISPATCH_DELAY_MS, 4000 + EVENT_DISPATCH_DELAY_MS]);
  });

  it('runs in its own DB scope and tenant, not in the scope of the audit write', async () => {
    const { deps } = makeDeps([trigger('w1', ['page.deleted'])]);
    const seen: Array<{ store: unknown; tenant: string }> = [];
    deps.run = async () => {
      seen.push({ store: getRequestDb(), tenant: getCurrentTenantId() });
    };
    let outer: unknown;
    const { result } = inRequest(() =>
      runWithRequestDb(() => {
        outer = getRequestDb();
        return dispatchEventWatches('t1', pageDeleted, deps);
      }),
    );
    await vi.advanceTimersByTimeAsync(EVENT_DISPATCH_DELAY_MS);
    await result;
    expect(seen).toHaveLength(1);
    expect(seen[0]!.store).toBeDefined();
    expect(seen[0]!.store).not.toBe(outer);
    expect(seen[0]!.tenant).toBe('t1');
  });

  it('swallows a failed dispatch; the next tick catches the watch up', async () => {
    const { deps } = makeDeps([trigger('w1', ['page.deleted'])]);
    deps.run = async () => {
      throw new Error('db down');
    };
    const { result } = inRequest(() => dispatchEventWatches('t1', pageDeleted, deps));
    await vi.advanceTimersByTimeAsync(EVENT_DISPATCH_DELAY_MS);
    await expect(result).resolves.toBeUndefined();

    const repository = {
      eventTriggers: vi.fn(async () => [trigger('w1', ['page.deleted'])]),
      pendingEventWatchIds: vi.fn(async () => ['w1']),
      markDue: vi.fn(async (ids: string[]) => ids.length),
    };
    const due: WatchView[] = [];
    const claimDue = vi.fn(async () => due.splice(0));
    const run = vi.fn(async () => null);
    const swept = await runAgentWatchesSweep(
      {
        repository: { claimDue },
        run,
        clock: Date.now,
        catchUp: async (now) => {
          const marked = await catchUpEventWatches(repository, 't1', now);
          due.push({ id: 'w1', ownerId: 'u1' } as WatchView);
          return marked;
        },
      },
      new Date(),
    );
    expect(repository.pendingEventWatchIds).toHaveBeenCalledWith('t1', [trigger('w1', ['page.deleted'])]);
    expect(repository.markDue).toHaveBeenCalledWith(['w1'], expect.any(Date));
    expect(swept.markedDue).toBe(1);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
