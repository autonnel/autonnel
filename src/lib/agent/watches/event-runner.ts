import { runWithContext } from '@/lib/tenant/context';
import type { Principal } from '@/modules/shared-kernel/principal';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';
import { featureForAction, triggerActionsForPattern } from '@/lib/audit/actions';
import type { AuditEventSource } from '@/lib/audit/repository';
import type { AuditEntryView } from '@/lib/audit/types';
import { isAuditEntryVisible } from '@/lib/audit/visibility';
import type { VisibleFunnels } from '@/lib/plugins/types';
import { BUDGET_EXHAUSTED_RUN } from '../budget';
import { capToolResult, type AgentTool } from '../loop';
import {
  ERROR_STREAK,
  explain,
  judgeOnce,
  ownerContext,
  observeOnce,
  OBSERVATION_MAX_BYTES,
  PAUSED_NO_OWNER,
  PAUSED_NO_WATCHES,
  pausedMissingTool,
  type JudgeValues,
} from './judge-once';
import { watchKeyFor, type WatchKeyRepository, type WatchKeyView } from './keys';
import { eventJudgeData, resolveWatchArgs } from './macros';
import { EVENT_DISPATCH_DELAY_MS, EVENT_MIN_RUN_GAP_MS } from './event-index';
import { renderWatchMessage, EVENT_LINES_MAX, type WatchEventLine, type WatchNotifyDetail, type WatchNotifyKind } from './notify';
import { redactAiText, stripNotified, stripUrls } from './redact';
import type { EventRunWrite, WatchRepository } from './repository';
import type { WatchRunDeps } from './runner';
import { describeJudge, EVENT_ROOT, watchTimezone, type EventWatchSpec } from './spec';
import type { NotifyResult, WatchOutcome, WatchRunView, WatchState, WatchView } from './types';

// Entries newer than this are left for a later run, so a lower seq that commits late is never passed.
export const EVENT_LAG_MS = 10_000;
export const EVENT_BATCH = 50;
export const EVENT_LLM_RUNS_PER_HOUR = 12;
// Event watches are due only when the dispatcher or the cron marks them; between runs they wait a day.
export const EVENT_IDLE_MS = 24 * 60 * 60_000;
// After an error or a spent AI allowance the remaining entries are retried this much later.
export const EVENT_RETRY_MS = 5 * 60_000;
// Well under the cron lock: a run stops taking entries after this and keeps the progress it made.
export const EVENT_RUN_BUDGET_MS = 120_000;
const HOUR_MS = 60 * 60_000;

export const pausedMissingAction = (action: string) => `The owner can no longer see ${action} events.`;

export interface EventWatchDeps {
  source: AuditEventSource;
  keys: Pick<WatchKeyRepository, 'get'>;
  repository: Pick<WatchRepository, 'finishIdle' | 'runStartsSince'>;
  visibleFor(principal: Principal): Promise<VisibleFunnels>;
  // Starts of AI-judged runs, kept apart from run rows: a run that loses its claim or is killed records no row.
  attempts: {
    record(watchId: string, at: Date): Promise<void>;
    since(watchId: string, since: Date): Promise<Date[]>;
  };
}

type EntryOutcome = 'alert' | 'ok' | 'skipped' | 'error';

interface Evaluated {
  seq: string;
  key: string;
  action: string;
  outcome: EntryOutcome;
  data: Record<string, unknown>;
  values: JudgeValues | null;
}

function eventLine(entry: AuditEntryView, values: JudgeValues | null): WatchEventLine {
  const page = entry.context?.pages.find((p) => p.pageId === entry.entityId) ?? (entry.entityType === 'page' ? entry.context?.pages[0] : undefined);
  const reason = typeof values?.reason === 'string' ? values.reason : null;
  return {
    action: entry.action,
    label: entry.entityLabel ?? entry.entityId ?? entry.entityType,
    url: page?.url ?? null,
    actor: entry.actorLabel,
    at: entry.occurredAt,
    ...(reason ? { reason } : {}),
  };
}

const keyAlertDue = (key: WatchKeyView | undefined, now: Date, cooldownMs: number) =>
  !key || key.state !== 'alerting' || !key.lastAlertAt || now.getTime() - new Date(key.lastAlertAt).getTime() >= cooldownMs;

export async function runEventWatch(watch: WatchView, deps: WatchRunDeps, now: Date): Promise<WatchRunView | null> {
  const ev = deps.events;
  if (!ev) throw new Error('Event watch dependencies are missing.');
  const started = Date.now();
  const spec = watch.spec as EventWatchSpec;
  const trigger = spec.trigger.events;
  const cooldownMs = spec.cooldownMinutes * 60_000;
  const expireBefore = new Date(now.getTime() - cooldownMs);
  const cursor = watch.eventCursor == null ? null : BigInt(watch.eventCursor);
  const reading = describeJudge(spec);

  const idle = async (nextRunAt: Date, newCursor?: bigint) => {
    await ev.repository.finishIdle(watch.id, { claimedUntil: watch.lockedUntil, nextRunAt, cursor: newCursor, expireBefore });
    return null;
  };

  const finish = async (
    patch: { state: WatchState; consecutiveErrors: number; nextRunAt: Date; lastAlertAt?: Date; pausedReason?: string },
    run: { outcome: WatchOutcome; values: unknown; observation: unknown; error: string | null },
    write: Omit<EventRunWrite, 'claimedUntil' | 'at' | 'expireBefore'>,
  ) =>
    deps.repository.finishRun(
      watch.id,
      { ...patch, lastRunAt: now },
      {
        startedAt: now.toISOString(),
        ms: Date.now() - started,
        outcome: run.outcome,
        values: run.values as WatchRunView['values'],
        observation: run.observation == null ? null : capToolResult(run.observation, OBSERVATION_MAX_BYTES),
        error: run.error ? stripUrls(run.error) : null,
        notified: null,
      },
      { ...write, claimedUntil: watch.lockedUntil, at: now, expireBefore },
    );

  const pause = async (reason: string): Promise<WatchRunView | null> => {
    const finished = await finish(
      { state: 'paused', consecutiveErrors: watch.consecutiveErrors, nextRunAt: now, pausedReason: reason },
      { outcome: 'paused', values: null, observation: null, error: reason },
      { alerted: [], seen: [], stateFromKeys: false },
    );
    if (!finished) return null;
    if (finished.applied && watch.state !== 'paused') {
      const { subject, body } = renderWatchMessage(watch, 'paused', { reading, values: null, link: null, reason });
      await deps.notifyAdmins(subject, body);
    }
    return finished.run;
  };

  const principal = await deps.principalFor(watch.ownerId);
  if (!principal) return pause(PAUSED_NO_OWNER);
  if (!principal.permissions.has(toFeatureKey('AGENT_WATCHES'))) return pause(PAUSED_NO_WATCHES);
  const actions = [...new Set(trigger.actions.flatMap(triggerActionsForPattern))];
  const lost = actions.find((a) => {
    const feature = featureForAction(a);
    return !feature || !principal.permissions.has(feature);
  });
  if (lost) return pause(pausedMissingAction(lost));
  const tools = await deps.toolsFor(principal);
  const byName = new Map(tools.map((t) => [t.name, t]));
  const missing = spec.observe.find((s) => !byName.has(s.tool));
  if (missing) return pause(pausedMissingTool(missing.tool));

  // A watch saved without a cursor starts at the newest entry: history never alerts.
  if (cursor === null) return idle(new Date(now.getTime() + EVENT_IDLE_MS), await ev.source.latestSeq(deps.tenantId));

  // A watch claimed early (by a pending mark or a full batch) waits out the gap so close changes share a run.
  const gapEnd = watch.lastRunAt ? new Date(watch.lastRunAt).getTime() + EVENT_MIN_RUN_GAP_MS : 0;
  if (now.getTime() < gapEnd) return idle(new Date(gapEnd));

  const filter = { tenantId: deps.tenantId, actions, entityType: trigger.entityType, entityIds: trigger.entityIds };
  // Entries left past the cursor (inside the lag window or written during the run) are read again soon.
  const restAt = async (after: bigint) =>
    new Date(now.getTime() + ((await ev.source.hasAfter({ ...filter, after })) ? EVENT_DISPATCH_DELAY_MS : EVENT_IDLE_MS));

  const entries = await ev.source.read({ ...filter, after: cursor, lagMs: EVENT_LAG_MS, limit: EVENT_BATCH });
  if (entries.length === 0) return idle(await restAt(cursor));

  if (spec.judge.tier !== 'A') {
    const since = new Date(now.getTime() - HOUR_MS);
    const [runs, tried] = await Promise.all([ev.repository.runStartsSince(watch.id, since), ev.attempts.since(watch.id, since)]);
    const starts = [...new Set([...runs, ...tried].map((d) => d.getTime()))].sort((a, b) => a - b);
    if (starts.length >= EVENT_LLM_RUNS_PER_HOUR) {
      return idle(new Date(starts[starts.length - EVENT_LLM_RUNS_PER_HOUR]! + HOUR_MS));
    }
    await ev.attempts.record(watch.id, now);
  }

  const writeStep = spec.observe.find((s) => byName.get(s.tool)!.kind !== 'read');
  const readTools: AgentTool[] = tools
    .filter((t) => t.kind === 'read')
    .map((t) => ({ ...t, run: (args: unknown) => runWithContext({ tenantId: deps.tenantId, principal }, () => t.run(args)) }));
  const context = ownerContext(deps.memory, watch);
  const visible = await ev.visibleFor(principal);
  const known = await ev.keys.get(watch.id, entries.map(watchKeyFor));
  const timezone = watchTimezone(spec);

  let lastSeq = cursor;
  let skipped = 0;
  let error: string | null = writeStep ? `Watch tools must be read-only: ${writeStep.tool} changes data.` : null;
  let budgetSpent = false;
  let outOfTime = false;
  const evaluated: Evaluated[] = [];
  const alertedEntries: { entry: AuditEntryView; values: JudgeValues }[] = [];
  const alertWrites = new Map<string, Date>();
  const heldBack = new Set<string>();
  let anyTrue = false;
  const pastDeadline = () => deps.deadline !== undefined && Date.now() >= deps.deadline;

  for (const entry of error ? [] : entries) {
    if (pastDeadline()) return null;
    if (Date.now() - started >= EVENT_RUN_BUDGET_MS) {
      outOfTime = true;
      break;
    }
    const seq = BigInt(entry.seq);
    if (!isAuditEntryVisible(entry.context, visible)) {
      skipped++;
      lastSeq = seq;
      continue;
    }
    const key = watchKeyFor(entry);
    const base = { [EVENT_ROOT]: eventJudgeData(entry) };
    const observed = await observeOnce({
      watchId: watch.id,
      steps: spec.observe,
      argsFor: (step) => resolveWatchArgs(step.args, now, timezone, entry),
      byName,
      tenantId: deps.tenantId,
      principal,
      timeoutMs: deps.toolTimeoutMs,
      data: base,
    });
    const judged = observed.ok
      ? await judgeOnce(spec.judge, observed.data, { llm: deps.llm, notifyBudgetExhausted: deps.notifyBudgetExhausted, readTools, context })
      : ({ kind: 'failed', error: observed.error } as const);

    if (judged.kind === 'skipped' && judged.budget) {
      budgetSpent = true;
      break;
    }
    if (judged.kind === 'failed') {
      error = judged.error;
      evaluated.push({ seq: entry.seq, key, action: entry.action, outcome: 'error', data: observed.data, values: null });
      // After the error streak the entry is given up on, so one bad entry cannot hold the watch forever.
      if (watch.consecutiveErrors + 1 >= ERROR_STREAK) lastSeq = seq;
      break;
    }
    lastSeq = seq;
    if (judged.kind === 'skipped') {
      evaluated.push({ seq: entry.seq, key, action: entry.action, outcome: 'skipped', data: observed.data, values: judged.values });
      continue;
    }
    evaluated.push({ seq: entry.seq, key, action: entry.action, outcome: judged.alert ? 'alert' : 'ok', data: observed.data, values: judged.values });
    if (!judged.alert) continue;
    anyTrue = true;
    const prior = known.get(key);
    if (!alertWrites.has(key) && keyAlertDue(prior, now, cooldownMs)) {
      alertWrites.set(key, prior?.state === 'alerting' && prior.firstAlertAt ? new Date(prior.firstAlertAt) : now);
      alertedEntries.push({ entry, values: judged.values });
    } else {
      heldBack.add(key);
    }
  }

  if (pastDeadline()) return null;

  const consecutiveErrors = error ? watch.consecutiveErrors + 1 : 0;
  const streak = error !== null && consecutiveErrors >= ERROR_STREAK;
  const nextRunAt =
    error || budgetSpent
      ? new Date(now.getTime() + EVENT_RETRY_MS)
      : outOfTime || entries.length >= EVENT_BATCH
        ? now
        : await restAt(lastSeq);
  const outcome: WatchOutcome = anyTrue
    ? 'alert'
    : error
      ? 'error'
      : evaluated.some((e) => e.outcome === 'ok')
        ? 'ok'
        : 'skipped';
  const values = {
    entries: evaluated.filter((e) => e.outcome !== 'error').length,
    alerted: alertedEntries.slice(0, EVENT_LINES_MAX).map(({ entry }) => ({
      key: watchKeyFor(entry),
      action: entry.action,
      entityLabel: entry.entityLabel,
    })),
    skipped,
  };
  const observation = { entries: evaluated.map(({ seq, key, action, outcome: o, data, values: v }) => ({ seq, key, action, outcome: o, values: v, data })) };

  const finished = await finish(
    {
      state: streak ? 'error' : 'ok',
      consecutiveErrors,
      nextRunAt,
      ...(alertedEntries.length ? { lastAlertAt: now } : {}),
    },
    { outcome, values, observation, error: error ?? (budgetSpent ? BUDGET_EXHAUSTED_RUN : null) },
    {
      cursor: lastSeq,
      alerted: [...alertWrites].map(([key, firstAlertAt]) => ({ key, firstAlertAt })),
      seen: [...heldBack].filter((k) => !alertWrites.has(k)),
      stateFromKeys: !streak,
    },
  );
  if (!finished) return null;
  const { run, applied } = finished;
  if (!applied) return run;

  const link = watch.linkOrigin ? `${watch.linkOrigin.replace(/\/+$/, '')}/agent/alerts/${run.id}` : null;
  const notified: NotifyResult[] = [];
  const send = async (kind: WatchNotifyKind, detail: WatchNotifyDetail) => notified.push(...(await deps.notify(watch, kind, detail)));

  if (alertedEntries.length) {
    const detail: WatchNotifyDetail = {
      reading,
      values: null,
      link,
      events: { total: alertedEntries.length, lines: alertedEntries.slice(0, EVENT_LINES_MAX).map(({ entry, values: v }) => eventLine(entry, v)), timezone },
    };
    if (spec.notify.explain) {
      const data = evaluated.filter((e) => e.outcome === 'alert').map((e) => e.data);
      const text = await explain(deps.llm, { watchName: watch.name, reading, values, data, tools: readTools, context: await context() });
      detail.explanation = text === null ? null : redactAiText(text);
    }
    await send('alert', detail);
  }
  if (error && consecutiveErrors === ERROR_STREAK) await send('error', { reading, values: null, link });
  if (notified.length === 0) return run;
  const stripped = stripNotified(notified);
  await deps.repository.setRunNotified(run.id, stripped);
  return { ...run, notified: stripped };
}
