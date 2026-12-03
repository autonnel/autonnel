import { Prisma } from '@prisma/client';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { getBasePrisma } from '@/lib/db';
import { auditContentHash, auditOnlyRead, diffFields, recordAudit } from '@/lib/audit/record';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { EVENT_MIN_RUN_GAP_MS, eventTriggersOf, invalidateEventTriggers, type EventWatchTrigger } from './event-index';
import type { ForeachState, NotifyResult, WatchManager, WatchOutcome, WatchRunView, WatchState, WatchView } from './types';

const RUNS_MAX = 100;
const OBSERVATION_MAX_BYTES = 16 * 1024;
const ERROR_MAX_CHARS = 2000;

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

export const toWatchView = (r: any): WatchView => ({
  id: r.id,
  ownerId: r.ownerId,
  name: r.name,
  sentence: r.sentence,
  spec: r.spec,
  state: r.state as WatchState,
  pausedReason: r.pausedReason ?? null,
  consecutiveErrors: r.consecutiveErrors ?? 0,
  nextRunAt: new Date(r.nextRunAt).toISOString(),
  lastRunAt: iso(r.lastRunAt),
  lastAlertAt: iso(r.lastAlertAt),
  lockedUntil: iso(r.lockedUntil),
  linkOrigin: r.linkOrigin ?? null,
  eventCursor: r.eventCursor == null ? null : String(r.eventCursor),
  foreachState: (r.foreachState ?? null) as ForeachState | null,
  goalId: r.goalId ?? null,
  managedBy: (r.managedBy ?? null) as WatchManager | null,
  createdAt: new Date(r.createdAt).toISOString(),
  updatedAt: new Date(r.updatedAt).toISOString(),
});

const toRunView = (r: any): WatchRunView => ({
  id: r.id,
  watchId: r.watchId,
  startedAt: new Date(r.startedAt).toISOString(),
  ms: r.ms,
  outcome: r.outcome as WatchOutcome,
  values: r.values ?? null,
  observation: r.observation ?? null,
  error: r.error ?? null,
  notified: (r.notified ?? null) as NotifyResult[] | null,
});

const capObservation = (value: unknown): unknown => {
  if (value == null) return undefined;
  const text = JSON.stringify(value);
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= OBSERVATION_MAX_BYTES) return value;
  return { truncated: true, preview: bytes.subarray(0, OBSERVATION_MAX_BYTES - 64).toString('utf8') };
};

const claimable = (now: Date) => ({
  state: { not: 'paused' },
  nextRunAt: { lte: now },
  OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
});

export interface WatchCreateInput {
  ownerId: string;
  name: string;
  sentence: string;
  spec: unknown;
  nextRunAt: Date;
  linkOrigin: string | null;
  eventCursor?: bigint | null;
  goalId?: string;
  managedBy?: WatchManager;
}

export const watchCreateData = (input: WatchCreateInput) => ({
  ownerId: input.ownerId,
  name: input.name,
  sentence: input.sentence,
  spec: input.spec as any,
  state: 'ok',
  nextRunAt: input.nextRunAt,
  linkOrigin: input.linkOrigin,
  ...(input.eventCursor != null ? { eventCursor: input.eventCursor } : {}),
  ...(input.goalId ? { goalId: input.goalId } : {}),
  ...(input.managedBy ? { managedBy: input.managedBy } : {}),
});

export interface WatchPatch {
  ownerId: string;
  name: string;
  sentence: string;
  spec: unknown;
  nextRunAt: Date;
  state: WatchState;
  pausedReason: string | null;
  consecutiveErrors: number;
  linkOrigin: string | null;
  eventCursor: bigint;
  foreachState: ForeachState | null;
  goalId: string | null;
  managedBy: WatchManager | null;
}

type FinishPatch = {
  state: WatchState;
  consecutiveErrors: number;
  lastRunAt: Date;
  lastAlertAt?: Date;
  nextRunAt: Date;
  pausedReason?: string | null;
};

// Per-key writes of an event or collection watch run, applied with its run in one transaction.
export interface EventRunWrite {
  // The lock this run claimed with: nothing is applied when another run holds the watch.
  claimedUntil: string | null;
  // Left out (a pause) keeps the cursor where it is.
  cursor?: bigint;
  alerted: { key: string; firstAlertAt: Date }[];
  // Keys that matched again but were held back by the cooldown: they stay alerting.
  seen: string[];
  at: Date;
  // Event watches: alerting keys not matched since this time go back to ok.
  expireBefore?: Date;
  // Collection watches: keys of items checked (or listed on the first read); missing rows are added as ok.
  checked?: string[];
  // Collection watches: keys judged fine again go back to ok.
  recovered?: string[];
  // Collection watches: the keys of every item in the collection. Alerting keys outside it go back to ok.
  present?: string[];
  foreachState?: ForeachState;
  // Set the watch state from its keys (alerting while any key alerts) instead of patch.state.
  stateFromKeys: boolean;
}

export interface EventIdleWrite {
  claimedUntil: string | null;
  nextRunAt: Date;
  cursor?: bigint;
  expireBefore?: Date;
}

type KeyWrite = Pick<EventRunWrite, 'alerted' | 'seen' | 'at' | 'expireBefore' | 'recovered' | 'present' | 'checked'>;

async function applyKeys(tx: any, watchId: string, w: KeyWrite): Promise<number> {
  for (const { key, firstAlertAt } of w.alerted) {
    await tx.agentWatchKey.upsert({
      where: { watchId_key: { watchId, key } },
      create: { watchId, key, state: 'alerting', firstAlertAt, lastAlertAt: w.at, lastSeenAt: w.at },
      update: { state: 'alerting', firstAlertAt, lastAlertAt: w.at, lastSeenAt: w.at },
    });
  }
  if (w.checked?.length) {
    const data = [...new Set(w.checked)].map((key) => ({ watchId, key, state: 'ok', lastSeenAt: w.at }));
    await tx.agentWatchKey.createMany({ data, skipDuplicates: true });
  }
  if (w.seen.length) await tx.agentWatchKey.updateMany({ where: { watchId, key: { in: [...new Set(w.seen)] } }, data: { lastSeenAt: w.at } });
  if (w.recovered?.length) {
    await tx.agentWatchKey.updateMany({ where: { watchId, key: { in: [...new Set(w.recovered)] } }, data: { state: 'ok', lastSeenAt: w.at } });
  }
  if (w.present) {
    const present = [...new Set(w.present)];
    await tx.agentWatchKey.updateMany({ where: { watchId, state: 'alerting', key: { notIn: present } }, data: { state: 'ok' } });
    if (present.length) await tx.agentWatchKey.updateMany({ where: { watchId, key: { in: present } }, data: { lastSeenAt: w.at } });
  }
  if (w.expireBefore) {
    await tx.agentWatchKey.updateMany({ where: { watchId, state: 'alerting', lastSeenAt: { lt: w.expireBefore } }, data: { state: 'ok' } });
  }
  return tx.agentWatchKey.count({ where: { watchId, state: 'alerting' } });
}

export class WatchRepository {
  constructor(
    private readonly db: any,
    private readonly baseDb?: any,
  ) {}

  async count(): Promise<number> {
    return this.db.agentWatch.count();
  }

  async create(input: WatchCreateInput): Promise<WatchView> {
    const view = toWatchView(await this.db.agentWatch.create({ data: watchCreateData(input) }));
    await invalidateEventTriggers(getCurrentTenantId());
    recordWatchCreated(view);
    return view;
  }

  async get(id: string): Promise<WatchView | null> {
    const row = await this.db.agentWatch.findFirst({ where: { id } });
    return row ? toWatchView(row) : null;
  }

  async list(filter: { goalId?: string } = {}): Promise<WatchView[]> {
    const rows = await this.db.agentWatch.findMany({ where: filter.goalId ? { goalId: filter.goalId } : undefined, orderBy: { createdAt: 'desc' } });
    return rows.map(toWatchView);
  }

  async update(id: string, patch: Partial<WatchPatch>): Promise<WatchView | null> {
    const data: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) data[k] = v;
    if (patch.foreachState === null) data.foreachState = Prisma.DbNull;
    const before = await auditOnlyRead(() => this.get(id), null);
    const res = await this.db.agentWatch.updateMany({ where: { id }, data });
    if (res.count === 0) return null;
    await invalidateEventTriggers(getCurrentTenantId());
    const after = await this.get(id);
    if (before && after) recordWatchUpdate(before, after);
    return after;
  }

  async setEventCursor(id: string, cursor: bigint): Promise<boolean> {
    const res = await this.db.agentWatch.updateMany({ where: { id }, data: { eventCursor: cursor } });
    return res.count > 0;
  }

  async remove(id: string): Promise<boolean> {
    const before = await auditOnlyRead(() => this.get(id), null);
    const res = await this.db.agentWatch.deleteMany({ where: { id } });
    if (res.count > 0) await invalidateEventTriggers(getCurrentTenantId());
    if (res.count > 0 && before) recordWatchDeleted(before);
    return res.count > 0;
  }

  async claimDue(now: Date, limit: number, lockMs: number, ids?: string[]): Promise<WatchView[]> {
    const candidates = await this.db.agentWatch.findMany({
      where: { ...claimable(now), ...(ids ? { id: { in: ids } } : {}) },
      orderBy: { nextRunAt: 'asc' },
      take: limit,
      select: { id: true },
    });
    const lockedUntil = new Date(now.getTime() + lockMs);
    const claimed: WatchView[] = [];
    for (const { id } of candidates) {
      const res = await this.db.agentWatch.updateMany({ where: { id, ...claimable(now) }, data: { lockedUntil } });
      if (res.count !== 1) continue;
      const row = await this.db.agentWatch.findFirst({ where: { id } });
      if (row) claimed.push(toWatchView(row));
    }
    return claimed;
  }

  async eventTriggers(): Promise<EventWatchTrigger[]> {
    const rows = await this.db.agentWatch.findMany({ where: { state: { not: 'paused' } }, select: { id: true, spec: true } });
    return eventTriggersOf(rows);
  }

  // Never moves a watch later: one held back by an hourly cap or a retry only runs earlier. A watch that ran
  // within the minimum gap is marked for the end of the gap, so a stream of changes is read in few runs.
  async markDue(ids: string[], now: Date): Promise<number> {
    if (ids.length === 0) return 0;
    const rows = await this.db.agentWatch.findMany({
      where: { id: { in: ids }, state: { not: 'paused' }, nextRunAt: { gt: now } },
      select: { id: true, lastRunAt: true },
    });
    let marked = 0;
    for (const { id, lastRunAt } of rows as Array<{ id: string; lastRunAt: Date | null }>) {
      const gapEnd = lastRunAt ? new Date(lastRunAt).getTime() + EVENT_MIN_RUN_GAP_MS : 0;
      if (await this.markDueAt(id, new Date(Math.max(now.getTime(), gapEnd)))) marked++;
    }
    return marked;
  }

  async markDueAt(id: string, at: Date): Promise<boolean> {
    const res = await this.db.agentWatch.updateMany({
      where: { id, state: { not: 'paused' }, nextRunAt: { gt: at } },
      data: { nextRunAt: at },
    });
    return res.count === 1;
  }

  // One query for all of a tenant's event watches: those with audit rows past their cursor that match their trigger.
  async pendingEventWatchIds(tenantId: string, triggers: EventWatchTrigger[]): Promise<string[]> {
    if (triggers.length === 0) return [];
    const params: unknown[] = [tenantId];
    const param = (value: unknown) => {
      params.push(value);
      return `$${params.length}`;
    };
    const parts = triggers.map((t) => {
      const conds = ['a."tenantId" = $1', 'a.seq > w."eventCursor"', `a.action = ANY(${param(t.actions)}::text[])`];
      if (t.entityType) conds.push(`a."entityType" = ${param(t.entityType)}`);
      if (t.entityIds) conds.push(`a."entityId" = ANY(${param(t.entityIds)}::text[])`);
      return `SELECT w.id FROM "agent_watches" w WHERE w."tenantId" = $1 AND w.id = ${param(t.id)} AND w.state <> 'paused'
        AND (w."eventCursor" IS NULL OR EXISTS (SELECT 1 FROM "audit_log" a WHERE ${conds.join(' AND ')}))`;
    });
    const db = this.baseDb ?? getBasePrisma();
    const rows = (await db.$queryRawUnsafe(parts.join(' UNION ALL '), ...params)) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  }

  async finishRun(
    watchId: string,
    watchPatch: FinishPatch,
    run: Omit<WatchRunView, 'id' | 'watchId'>,
    event?: EventRunWrite,
  ): Promise<{ run: WatchRunView; applied: boolean } | null> {
    const exists = await this.db.agentWatch.findFirst({ where: { id: watchId } });
    if (!exists) return null;
    const runData = {
      watchId,
      startedAt: new Date(run.startedAt),
      ms: run.ms,
      outcome: run.outcome,
      values: run.values ?? undefined,
      observation: capObservation(run.observation) as any,
      error: run.error ? run.error.slice(0, ERROR_MAX_CHARS) : undefined,
      notified: run.notified ?? undefined,
    };
    try {
      if (event) return await this.finishEventRun(watchId, watchPatch, runData, event);
      // A pause made while the run was in flight (by a user) wins over anything the run decided.
      const applyWhere = { id: watchId, state: { not: 'paused' } };
      const [patched, , created] = await this.db.$transaction([
        this.db.agentWatch.updateMany({ where: applyWhere, data: { ...watchPatch, lockedUntil: null } }),
        this.db.agentWatch.updateMany({ where: { id: watchId }, data: { lockedUntil: null } }),
        this.db.agentWatchRun.create({ data: runData }),
      ]);
      return { run: toRunView(created), applied: patched.count === 1 };
    } catch (err) {
      if (!(await this.db.agentWatch.findFirst({ where: { id: watchId } }))) return null;
      throw err;
    }
  }

  // The cursor, keys and state move only while this run still holds the claim and the watch is not paused,
  // so an entry is never evaluated by two runs and never skipped by a run whose result was dropped.
  private async finishEventRun(
    watchId: string,
    watchPatch: FinishPatch,
    runData: Record<string, unknown>,
    event: EventRunWrite,
  ): Promise<{ run: WatchRunView; applied: boolean } | null> {
    const lockedUntil = event.claimedUntil ? new Date(event.claimedUntil) : null;
    return this.db.$transaction(async (tx: any) => {
      const patched = await tx.agentWatch.updateMany({
        where: { id: watchId, state: { not: 'paused' }, lockedUntil },
        data: {
          ...watchPatch,
          lockedUntil: null,
          ...(event.cursor !== undefined ? { eventCursor: event.cursor } : {}),
          ...(event.foreachState !== undefined ? { foreachState: event.foreachState } : {}),
        },
      });
      if (patched.count === 1) {
        const alerting = await applyKeys(tx, watchId, event);
        if (event.stateFromKeys) await tx.agentWatch.updateMany({ where: { id: watchId }, data: { state: alerting > 0 ? 'alerting' : 'ok' } });
      } else {
        const released = await tx.agentWatch.updateMany({ where: { id: watchId, lockedUntil }, data: { lockedUntil: null } });
        // Another run holds the claim and evaluates the same entries: this one leaves no trace.
        if (released.count === 0) return null;
      }
      const created = await tx.agentWatchRun.create({ data: runData });
      return { run: toRunView(created), applied: patched.count === 1 };
    });
  }

  // Releases an event watch that had nothing to evaluate (or a collection watch held back), without recording a run.
  async finishIdle(watchId: string, write: EventIdleWrite): Promise<boolean> {
    const lockedUntil = write.claimedUntil ? new Date(write.claimedUntil) : null;
    return this.db.$transaction(async (tx: any) => {
      const patched = await tx.agentWatch.updateMany({
        where: { id: watchId, state: { not: 'paused' }, lockedUntil },
        data: { nextRunAt: write.nextRunAt, lockedUntil: null, ...(write.cursor !== undefined ? { eventCursor: write.cursor } : {}) },
      });
      if (patched.count !== 1) {
        await tx.agentWatch.updateMany({ where: { id: watchId, lockedUntil }, data: { lockedUntil: null } });
        return false;
      }
      const alerting = await applyKeys(tx, watchId, { alerted: [], seen: [], at: write.nextRunAt, expireBefore: write.expireBefore });
      await tx.agentWatch.updateMany({
        where: { id: watchId, state: { in: ['ok', 'alerting'] } },
        data: { state: alerting > 0 ? 'alerting' : 'ok' },
      });
      return true;
    });
  }

  // Start times of runs after `since`, oldest first.
  async runStartsSince(watchId: string, since: Date): Promise<Date[]> {
    const rows = await this.db.agentWatchRun.findMany({
      where: { watchId, startedAt: { gt: since } },
      orderBy: { startedAt: 'asc' },
      select: { startedAt: true },
    });
    return rows.map((r: { startedAt: Date }) => new Date(r.startedAt));
  }

  async lastDecisiveOutcome(watchId: string): Promise<WatchOutcome | null> {
    const row = await this.db.agentWatchRun.findFirst({
      where: { watchId, outcome: { in: ['alert', 'recovered', 'ok'] } },
      orderBy: { startedAt: 'desc' },
      select: { outcome: true },
    });
    return row ? (row.outcome as WatchOutcome) : null;
  }

  async setRunNotified(runId: string, notified: NotifyResult[]): Promise<void> {
    await this.db.agentWatchRun.updateMany({ where: { id: runId }, data: { notified: notified as any } });
  }

  // Alert runs of a goal's watches, for the alerts review trigger.
  async alertRunsSince(goalId: string, since: Date): Promise<Array<{ startedAt: Date; notified: unknown }>> {
    return this.db.agentWatchRun.findMany({
      where: { outcome: 'alert', startedAt: { gte: since }, watch: { goalId } },
      select: { startedAt: true, notified: true },
      orderBy: { startedAt: 'desc' },
      take: 500,
    });
  }

  async listRuns(watchId: string, limit: number): Promise<WatchRunView[]> {
    const rows = await this.db.agentWatchRun.findMany({
      where: { watchId },
      orderBy: { startedAt: 'desc' },
      take: Math.min(Math.max(limit, 1), RUNS_MAX),
    });
    return rows.map(toRunView);
  }

  async getRun(runId: string): Promise<(WatchRunView & { watch: WatchView | null }) | null> {
    const row = await this.db.agentWatchRun.findFirst({ where: { id: runId }, include: { watch: true } });
    if (!row) return null;
    return { ...toRunView(row), watch: row.watch ? toWatchView(row.watch) : null };
  }

  async deleteRunsBefore(cutoff: Date): Promise<number> {
    const db = this.baseDb ?? getBasePrisma();
    const res = await db.agentWatchRun.deleteMany({ where: { startedAt: { lt: cutoff } } });
    return res.count;
  }
}

const watchEntity = (w: WatchView) => ({ entityType: 'watch', entityId: w.id, entityLabel: w.name });

// The spec holds webhook URLs and recipients, so it is recorded as a hash.
const auditFields = (w: WatchView) => ({
  name: w.name,
  sentence: w.sentence,
  ownerId: w.ownerId,
  spec: auditContentHash(w.spec),
  state: w.state,
  pausedReason: w.pausedReason,
  goalId: w.goalId,
});

export function recordWatchCreated(view: WatchView): void {
  recordAudit({
    ...watchEntity(view),
    action: 'watch.created',
    summary: `Created watch ${view.name}`,
    changes: diffFields({}, auditFields(view)),
  });
}

export function recordWatchDeleted(view: WatchView): void {
  recordAudit({ ...watchEntity(view), action: 'watch.deleted', summary: `Deleted watch ${view.name}` });
}

function recordWatchUpdate(before: WatchView, after: WatchView): void {
  const changes = diffFields(auditFields(before), auditFields(after));
  if (changes.length === 0) return;
  const paused = before.state !== 'paused' && after.state === 'paused';
  const resumed = before.state === 'paused' && after.state !== 'paused';
  const action = paused ? 'watch.paused' : resumed ? 'watch.resumed' : 'watch.updated';
  const verb = paused ? 'Paused' : resumed ? 'Resumed' : 'Changed';
  recordAudit({ ...watchEntity(after), action, summary: `${verb} watch ${after.name}`, changes });
}

export function makeWatchRepository(): WatchRepository {
  return new WatchRepository(getTenantPrisma());
}
