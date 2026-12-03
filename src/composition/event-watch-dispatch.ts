import { cachedEventTriggers, EVENT_DISPATCH_DELAY_MS, triggersMatching, type EventWatchTrigger, type WrittenEntry } from '@/lib/agent/watches/event-index';
import { makeWatchRepository } from '@/lib/agent/watches/repository';
import { setAuditWrittenHook } from '@/lib/audit/record';
import { disposeRequestDb, getRequestDb, runWithRequestDb } from '@/lib/db';
import { createLogger } from '@/lib/logger';
import { getAuditActor, getAuditDefer, runCollectingAudit, runWithTenant } from '@/lib/tenant/context';

const log = createLogger('AgentWatches');

export { EVENT_DISPATCH_DELAY_MS };
// Later entries of the same request push the dispatch back, never past this from the first one:
// the dispatch has to fit in the 30 s Workers allow after the response.
export const EVENT_DISPATCH_MAX_WAIT_MS = 15_000;
// Workers allow 30 s after the response: no run finishes after this, counted from the first entry.
export const EVENT_DISPATCH_DEADLINE_MS = 25_000;
// A run cut off by the runtime is picked up by the cron once this short lock expires.
export const EVENT_DISPATCH_LOCK_MS = 60_000;

// Left to the agent.watches tick, which would otherwise wait out the delay (cron, CLI) or wake itself (watch runs).
const UNDISPATCHED_ACTORS = new Set(['cron', 'watch', 'cli']);

// All matched watches are marked due; only the fast ones run now, the rest wait for the cron sweep.
export interface EventDispatchPlan {
  due: string[];
  immediate: string[];
  deadline: number;
}

export interface EventDispatchDeps {
  triggers(tenantId: string): Promise<EventWatchTrigger[]>;
  run(tenantId: string, plan: EventDispatchPlan): Promise<void>;
  sleep(ms: number): Promise<void>;
  clock(): number;
}

interface Pending {
  due: Set<string>;
  immediate: Set<string>;
  firstAt: number;
  dueAt: number;
}

// Pending dispatches are shared only within one request on Workers (I/O cannot cross requests), so they are
// keyed by the request's defer; Node has no defer and shares them across the process.
const pendingByScope = new WeakMap<object, Map<string, Pending>>();
const processScope = {};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function defaultEventDispatchDeps(): EventDispatchDeps {
  return {
    triggers: (tenantId) =>
      cachedEventTriggers(tenantId, () => runWithTenant(tenantId, () => makeWatchRepository().eventTriggers())),
    run: (tenantId, { due, immediate, deadline }) =>
      runWithTenant(tenantId, () =>
        runCollectingAudit({ kind: 'system' }, async () => {
          await makeWatchRepository().markDue(due, new Date());
          if (immediate.length === 0) return;
          const { makeWatchSweepDeps, runAgentWatchesSweep } = await import('./run-agent-watches');
          await runAgentWatchesSweep(makeWatchSweepDeps(tenantId, { deadline }), undefined, {
            ids: immediate,
            lockMs: EVENT_DISPATCH_LOCK_MS,
            deadline,
          });
        }),
      ),
    sleep,
    clock: Date.now,
  };
}

// Best effort: a lost or failed dispatch is caught up by the next agent.watches tick.
export function dispatchEventWatches(
  tenantId: string,
  entry: WrittenEntry,
  deps: EventDispatchDeps = defaultEventDispatchDeps(),
): Promise<void> | undefined {
  if (UNDISPATCHED_ACTORS.has(getAuditActor().kind)) return undefined;
  const defer = getAuditDefer();
  // On Workers the caller's DB scope ends with the audit write, so each step opens and closes its own.
  const ownDb = getRequestDb() !== undefined;
  const inOwnDb = <T>(fn: () => Promise<T>): Promise<T> =>
    ownDb
      ? runWithRequestDb(async () => {
        try {
          return await fn();
        } finally {
          await disposeRequestDb();
        }
      })
      : fn();
  const scope = defer ?? processScope;

  const task = (async () => {
    const matched = await inOwnDb(async () => triggersMatching(await deps.triggers(tenantId), entry));
    if (matched.length === 0) return;
    const add = (p: Pending) => {
      for (const t of matched) {
        p.due.add(t.id);
        if (t.fast) p.immediate.add(t.id);
      }
    };
    let byTenant = pendingByScope.get(scope);
    if (!byTenant) pendingByScope.set(scope, (byTenant = new Map()));
    const now = deps.clock();
    const current = byTenant.get(tenantId);
    if (current && now + EVENT_DISPATCH_DELAY_MS <= current.firstAt + EVENT_DISPATCH_MAX_WAIT_MS) {
      add(current);
      current.dueAt = Math.max(current.dueAt, now + EVENT_DISPATCH_DELAY_MS);
      return;
    }
    const pending: Pending = { due: new Set(), immediate: new Set(), firstAt: now, dueAt: now + EVENT_DISPATCH_DELAY_MS };
    add(pending);
    byTenant.set(tenantId, pending);
    try {
      for (let wait = pending.dueAt - deps.clock(); wait > 0; wait = pending.dueAt - deps.clock()) await deps.sleep(wait);
    } finally {
      if (byTenant.get(tenantId) === pending) byTenant.delete(tenantId);
    }
    await inOwnDb(() =>
      deps.run(tenantId, { due: [...pending.due], immediate: [...pending.immediate], deadline: pending.firstAt + EVENT_DISPATCH_DEADLINE_MS }),
    );
  })().catch((error) => {
    log.warn('event watch dispatch failed', { tenantId, action: entry.action, error });
  });
  defer?.(task);
  return task;
}

export function installEventWatchDispatch(): void {
  setAuditWrittenHook((tenantId, entry) => {
    void dispatchEventWatches(tenantId, entry);
  });
}
