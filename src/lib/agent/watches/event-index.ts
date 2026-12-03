import { cacheGetOrSet, getCache } from '@/lib/adapters/cache';
import { triggerActionsForPattern } from '@/lib/audit/actions';
import { createLogger } from '@/lib/logger';
import { isEventWatch, type WatchSpec } from './spec';

const log = createLogger('AgentWatches');

// What an audit write needs to know to wake the event watches it concerns: no cursor, so it stays valid.
export interface EventWatchTrigger {
  id: string;
  actions: string[];
  entityType: string | null;
  entityIds: string[] | null;
  // Short enough to run right after the change, inside the Workers time left after the response.
  // An explained alert is not: the explanation is a tool loop that runs after the run is committed.
  fast: boolean;
}

export const FAST_MAX_OBSERVE = 2;

// Past the runner's 10 s lag window, so the entry that woke the watch is readable when it runs.
export const EVENT_DISPATCH_DELAY_MS = 12_000;
// An event watch runs at most once per this, so a stream of single changes is batched into few messages.
export const EVENT_MIN_RUN_GAP_MS = 60_000;

export const EVENT_INDEX_TTL_SECONDS = 60;

const indexKey = (tenantId: string) => `agent:event-watches:${tenantId}`;

export function eventTriggersOf(rows: Array<{ id: string; spec: unknown }>): EventWatchTrigger[] {
  return rows.flatMap(({ id, spec }) => {
    if (!spec || typeof spec !== 'object' || !isEventWatch(spec as WatchSpec)) return [];
    const events = (spec as WatchSpec).trigger!.events;
    const actions = [...new Set(events.actions.flatMap(triggerActionsForPattern))];
    if (actions.length === 0) return [];
    const { judge, observe, notify } = spec as WatchSpec;
    const fast = judge.tier === 'A' && (observe?.length ?? 0) <= FAST_MAX_OBSERVE && !notify?.explain;
    return [{ id, actions, entityType: events.entityType ?? null, entityIds: events.entityIds?.length ? events.entityIds : null, fast }];
  });
}

// Active event watches of a tenant, cached so an audit write for a tenant without any costs one cache read.
export function cachedEventTriggers(tenantId: string, load: () => Promise<EventWatchTrigger[]>): Promise<EventWatchTrigger[]> {
  return cacheGetOrSet(indexKey(tenantId), EVENT_INDEX_TTL_SECONDS, load);
}

export async function invalidateEventTriggers(tenantId: string): Promise<void> {
  try {
    await getCache().delete(indexKey(tenantId));
  } catch (error) {
    log.warn('event watch index not invalidated', { tenantId, error });
  }
}

export interface WrittenEntry {
  action: string;
  entityType: string;
  entityId: string | null;
}

export const triggersMatching = (triggers: EventWatchTrigger[], entry: WrittenEntry): EventWatchTrigger[] =>
  triggers
    .filter(
      (t) =>
        t.actions.includes(entry.action) &&
        (!t.entityType || t.entityType === entry.entityType) &&
        (!t.entityIds || (entry.entityId !== null && t.entityIds.includes(entry.entityId))),
    );
