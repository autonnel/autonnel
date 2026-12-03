import { runWithContext } from '@/lib/tenant/context';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';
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
  PAUSED_NO_SCHEDULE,
  PAUSED_NO_WATCHES,
  pausedMissingTool,
  type JudgeValues,
} from './judge-once';
import type { WatchKeyRepository } from './keys';
import { itemMacroMissing, resolveWatchArgs } from './macros';
import { EVENT_LINES_MAX, renderWatchMessage, type WatchItemGroup, type WatchItemLine, type WatchNotifyDetail, type WatchNotifyKind } from './notify';
import { redactAiText, stripNotified, stripUrls } from './redact';
import type { EventRunWrite, WatchRepository } from './repository';
import type { WatchRunDeps } from './runner';
import { nextRun } from './schedule';
import { describeJudge, FOREACH_LIST_FIELDS, forEachLimit, ITEM_ROOT, watchTimezone } from './spec';
import type { ForeachState, NotifyResult, WatchOutcome, WatchRunView, WatchState, WatchView } from './types';

// Well under the sweep's claim budget: no item starts after this, items not reached wait for the next run.
export const FOREACH_RUN_BUDGET_MS = 45_000;
// Items checked at once per watch: two watches run at once and Workers allows about 6 open connections (pg and fetch).
export const FOREACH_CONCURRENCY = 2;
// AI-judged collection runs that may start per hour, so a run killed mid-way is not retried into the allowance.
export const FOREACH_LLM_RUNS_PER_HOUR = 2;
// A rotation needing more runs than this sends the owner one coverage warning.
export const COVERAGE_RUNS_MAX = 4;
export const KEY_PREFIX = 'item:';
const HOUR_MS = 60 * 60_000;
// Keys are stored in a unique btree index, which caps a row at about 2.7 kB.
const KEY_MAX = 512;
const LABEL_FIELDS = ['name', 'pageName', 'label', 'title', 'url', 'host', 'path'];

function fnv1a(text: string, seed: number): string {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

function itemKey(value: string | number): string {
  const key = `${KEY_PREFIX}${value}`;
  if (key.length <= KEY_MAX) return key;
  const hash = `${fnv1a(key, 0x811c9dc5)}${fnv1a(key, 0x01000193)}`;
  return `${key.slice(0, KEY_MAX - hash.length - 1)}#${hash}`;
}

export const notAList = (tool: string) => `forEach: ${tool} did not return a list.`;

export interface CollectionWatchDeps {
  keys: Pick<WatchKeyRepository, 'get'>;
  repository: Pick<WatchRepository, 'finishIdle' | 'runStartsSince'>;
  attempts: {
    record(watchId: string, at: Date): Promise<void>;
    since(watchId: string, since: Date): Promise<Date[]>;
  };
  notifyOwner(watch: WatchView, subject: string, body: string): Promise<void>;
}

interface Item {
  key: string;
  item: Record<string, unknown>;
}

type ItemResult =
  | { kind: 'alert' | 'ok' | 'skipped'; values: JudgeValues | null; data: Record<string, unknown>; fieldMissing?: true }
  | { kind: 'error'; error: string; data: Record<string, unknown> }
  | { kind: 'budget' };

export function collectionList(result: unknown): unknown[] | null {
  if (Array.isArray(result)) return result;
  if (result === null || typeof result !== 'object') return null;
  for (const field of FOREACH_LIST_FIELDS) {
    const list = (result as Record<string, unknown>)[field];
    if (Array.isArray(list)) return list;
  }
  return null;
}

// Items without a usable key are left out; the first item wins a duplicate key. Sorted by key, so a
// rotation resumes after the last key checked even when the collection's own order changes.
export function collectionItems(list: unknown[], keyField: string): Item[] {
  const byKey = new Map<string, Item>();
  for (const raw of list) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const value = item[keyField];
    const ok = (typeof value === 'string' && value !== '') || (typeof value === 'number' && Number.isFinite(value));
    if (!ok) continue;
    const key = itemKey(value as string | number);
    if (!byKey.has(key)) byKey.set(key, { key, item });
  }
  return [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

function itemLine({ key, item }: Item, values: JudgeValues | null): WatchItemLine {
  const label = LABEL_FIELDS.map((f) => item[f]).find((v): v is string => typeof v === 'string' && v !== '') ?? key.slice(KEY_PREFIX.length);
  const url = typeof item.url === 'string' && /^https?:\/\//.test(item.url) ? item.url : null;
  const reason = typeof values?.reason === 'string' ? values.reason : null;
  return { label, url, ...(reason ? { reason } : {}) };
}

const group = (lines: WatchItemLine[]): WatchItemGroup => ({ count: lines.length, lines: lines.slice(0, EVENT_LINES_MAX) });

export interface CoverageGap {
  total: number;
  perRun: number;
  runs: number;
  slow: boolean;
  // The collection tool cut its list (truncated: true), so some items are never checked.
  truncated: boolean;
  tool: string;
}

export function coverageMessage(watch: Pick<WatchView, 'name'>, gap: CoverageGap): { subject: string; body: string } {
  const lines = [`Watch: ${watch.name}`];
  if (gap.truncated) {
    lines.push(
      `${gap.tool} cut its list at ${gap.total} items (truncated), so items past that are never checked by this watch.`,
      'Raise the limit in forEach.args (list_live_links and list_live_pages take up to 500) or narrow the list (minVisits, adOnly, funnelId, host), or split it over several watches.',
    );
  }
  if (gap.slow) {
    lines.push(
      `This watch checks ${gap.total} items, about ${gap.perRun} per run, so a full pass takes about ${gap.runs} runs (more than ${COVERAGE_RUNS_MAX} schedule intervals).`,
      'Items are checked in turn, so a problem on one item can wait that long before it alerts.',
      'Raise forEach.limit, narrow the collection (for example minVisits or adOnly), or run the watch more often.',
    );
  }
  return { subject: `[Autonnel] Watch coverage: ${watch.name}`, body: lines.join('\n') };
}

export async function runCollectionWatch(watch: WatchView, deps: WatchRunDeps, now: Date): Promise<WatchRunView | null> {
  const col = deps.collections;
  const forEach = watch.spec.forEach;
  if (!col || !forEach) throw new Error('Collection watch dependencies are missing.');
  const started = Date.now();
  const spec = watch.spec;
  const cooldownMs = spec.cooldownMinutes * 60_000;
  const reading = describeJudge(spec);
  const timezone = watchTimezone(spec);
  const next = spec.schedule ? nextRun(spec.schedule.cron, spec.schedule.timezone, now) : null;
  const pastDeadline = () => deps.deadline !== undefined && Date.now() >= deps.deadline;

  const finish = (
    patch: { state: WatchState; consecutiveErrors: number; nextRunAt: Date; lastAlertAt?: Date; pausedReason?: string },
    run: { outcome: WatchOutcome; values: unknown; observation: unknown; error: string | null },
    write: Omit<EventRunWrite, 'claimedUntil' | 'at'>,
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
      { ...write, claimedUntil: watch.lockedUntil, at: now },
    );

  const pause = async (reason: string): Promise<WatchRunView | null> => {
    const finished = await finish(
      { state: 'paused', consecutiveErrors: watch.consecutiveErrors, nextRunAt: next ?? now, pausedReason: reason },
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

  const linkFor = (run: WatchRunView) => (watch.linkOrigin ? `${watch.linkOrigin.replace(/\/+$/, '')}/agent/alerts/${run.id}` : null);
  const record = async (run: WatchRunView, notified: NotifyResult[]) => {
    if (notified.length === 0) return run;
    const stripped = stripNotified(notified);
    await deps.repository.setRunNotified(run.id, stripped);
    return { ...run, notified: stripped };
  };

  // The collection was not read (or a step changes data): keys and rotation stay as they are.
  const failed = async (error: string): Promise<WatchRunView | null> => {
    const consecutiveErrors = watch.consecutiveErrors + 1;
    const streak = consecutiveErrors >= ERROR_STREAK;
    const finished = await finish(
      { state: streak ? 'error' : 'ok', consecutiveErrors, nextRunAt: next! },
      { outcome: 'error', values: null, observation: null, error },
      { alerted: [], seen: [], stateFromKeys: !streak },
    );
    if (!finished) return null;
    if (!finished.applied || consecutiveErrors !== ERROR_STREAK) return finished.run;
    return record(finished.run, await deps.notify(watch, 'error', { reading, values: null, link: linkFor(finished.run) }));
  };

  if (!next) return pause(PAUSED_NO_SCHEDULE);
  const principal = await deps.principalFor(watch.ownerId);
  if (!principal) return pause(PAUSED_NO_OWNER);
  if (!principal.permissions.has(toFeatureKey('AGENT_WATCHES'))) return pause(PAUSED_NO_WATCHES);
  const tools = await deps.toolsFor(principal);
  const byName = new Map(tools.map((t) => [t.name, t]));
  const toolNames = [forEach.tool, ...spec.observe.map((s) => s.tool)];
  const missing = toolNames.find((name) => !byName.has(name));
  if (missing) return pause(pausedMissingTool(missing));
  const writeTool = toolNames.find((name) => byName.get(name)!.kind !== 'read');
  if (writeTool) return failed(`Watch tools must be read-only: ${writeTool} changes data.`);

  if (spec.judge.tier !== 'A') {
    const since = new Date(now.getTime() - HOUR_MS);
    const [runs, tried] = await Promise.all([col.repository.runStartsSince(watch.id, since), col.attempts.since(watch.id, since)]);
    const starts = [...new Set([...runs, ...tried].map((d) => d.getTime()))].sort((a, b) => a - b);
    if (starts.length >= FOREACH_LLM_RUNS_PER_HOUR) {
      const allowedAt = starts[starts.length - FOREACH_LLM_RUNS_PER_HOUR]! + HOUR_MS;
      // The held-back run happens as soon as the cap allows it.
      await col.repository.finishIdle(watch.id, { claimedUntil: watch.lockedUntil, nextRunAt: new Date(allowedAt) });
      return null;
    }
    await col.attempts.record(watch.id, now);
  }

  const read = await observeOnce({
    watchId: watch.id,
    steps: [{ id: 'collection', tool: forEach.tool, args: forEach.args }],
    argsFor: (step) => resolveWatchArgs(step.args, now, timezone),
    byName,
    tenantId: deps.tenantId,
    principal,
    timeoutMs: deps.toolTimeoutMs,
  });
  if (!read.ok) return failed(read.error);
  const list = collectionList(read.data.collection);
  const listTruncated = (read.data.collection as { truncated?: unknown } | null)?.truncated === true;
  if (!list) return failed(notAList(forEach.tool));
  const items = collectionItems(list, forEach.key);

  const prior = watch.foreachState;
  const resumeAt = prior?.lastKey == null ? -1 : items.findIndex((i) => i.key > prior.lastKey!);
  const continuing = !!prior && resumeAt >= 0;
  const startIndex = continuing ? resumeAt : 0;
  const rotationRuns = (continuing ? prior.rotationRuns : 0) + 1;
  const rotationStartedAt = continuing ? prior.rotationStartedAt : now.toISOString();
  const perRun = forEachLimit(spec);
  const known = await col.keys.get(watch.id, items.map((i) => i.key));
  // Every item checked has a key row, so an item without one appeared since the last read: it goes first.
  const tracked = prior?.tracked === true;
  const fresh = tracked ? items.filter((i) => !known.has(i.key)).slice(0, perRun) : [];
  const freshKeys = new Set(fresh.map((i) => i.key));
  const rotationRest = items.slice(startIndex).filter((i) => !freshKeys.has(i.key));
  const rotationPart = rotationRest.slice(0, perRun - fresh.length);
  const slice = [...fresh, ...rotationPart];

  const readTools: AgentTool[] = tools
    .filter((t) => t.kind === 'read')
    .map((t) => ({ ...t, run: (args: unknown) => runWithContext({ tenantId: deps.tenantId, principal }, () => t.run(args)) }));
  const context = ownerContext(deps.memory, watch);

  const checkItem = async ({ item }: Item): Promise<ItemResult> => {
    const observed = await observeOnce({
      watchId: watch.id,
      steps: spec.observe,
      argsFor: (step) => resolveWatchArgs(step.args, now, timezone, undefined, item),
      skip: (step) => itemMacroMissing(step.args, item),
      byName,
      tenantId: deps.tenantId,
      principal,
      timeoutMs: deps.toolTimeoutMs,
      data: { [ITEM_ROOT]: item },
    });
    if (!observed.ok) return { kind: 'error', error: observed.error, data: observed.data };
    const judged = await judgeOnce(spec.judge, observed.data, { llm: deps.llm, notifyBudgetExhausted: deps.notifyBudgetExhausted, readTools, context });
    if (judged.kind === 'skipped' && judged.budget) return { kind: 'budget' };
    if (judged.kind === 'failed') return { kind: 'error', error: judged.error, data: observed.data };
    if (judged.kind === 'skipped') {
      const fieldMissing = spec.observe.some((step) => itemMacroMissing(step.args, item));
      return { kind: 'skipped', values: judged.values, data: observed.data, ...(fieldMissing ? { fieldMissing: true as const } : {}) };
    }
    return { kind: judged.alert ? 'alert' : 'ok', values: judged.values, data: observed.data };
  };

  const results: (ItemResult | undefined)[] = new Array(slice.length);
  let taken = 0;
  let budgetSpent = false;
  const canTake = () => !budgetSpent && !pastDeadline() && Date.now() - started < FOREACH_RUN_BUDGET_MS;
  const worker = async () => {
    while (taken < slice.length && canTake()) {
      const i = taken++;
      const result = await checkItem(slice[i]!);
      results[i] = result;
      if (result.kind === 'budget') budgetSpent = true;
    }
  };
  await Promise.all(Array.from({ length: Math.min(FOREACH_CONCURRENCY, slice.length) }, worker));
  if (pastDeadline()) return null;

  // Rotation progress is the run of rotation items checked without a gap.
  const rotationResults = results.slice(fresh.length);
  const gap = rotationResults.findIndex((r) => r === undefined || r.kind === 'budget');
  const done = gap === -1 ? rotationPart.length : gap;
  const reachedEnd = done >= rotationRest.length;
  const runsNeeded = reachedEnd ? rotationRuns : done > 0 ? rotationRuns + Math.ceil((rotationRest.length - done) / done) : 0;
  const slow = runsNeeded > COVERAGE_RUNS_MAX;
  const warnCoverage = !prior?.coverageWarnedAt && (slow || listTruncated);
  const coverageWarnedAt = warnCoverage ? now.toISOString() : (prior?.coverageWarnedAt ?? null);
  const foreachState: ForeachState =
    done > 0 || reachedEnd
      ? {
          lastKey: reachedEnd ? null : rotationPart[done - 1]!.key,
          rotationStartedAt,
          rotationRuns,
          total: items.length,
          lastRotationRuns: reachedEnd ? rotationRuns : (prior?.lastRotationRuns ?? null),
          coverageWarnedAt,
          tracked: true,
        }
      : {
          lastKey: null,
          rotationRuns: 0,
          lastRotationRuns: null,
          ...prior,
          rotationStartedAt: prior?.rotationStartedAt ?? now.toISOString(),
          total: items.length,
          coverageWarnedAt,
          tracked: true,
        };
  // The first read records every item, so only items added later count as new.
  const checked = tracked ? slice.filter((_, i) => results[i] && results[i]!.kind !== 'budget').map((s) => s.key) : items.map((i) => i.key);
  const failing: WatchItemLine[] = [];
  const still: WatchItemLine[] = [];
  const recoveredLines: WatchItemLine[] = [];
  const recovered: string[] = [];
  const alertWrites = new Map<string, Date>();
  const heldBack: string[] = [];
  // Alerting items that cannot be judged any more: they go back to ok without a recovery line.
  const dropped = new Set<string>();
  const alertedData: unknown[] = [];
  const errors: string[] = [];
  let judged = 0;
  let alerting = 0;
  let fine = 0;
  slice.forEach((entry, i) => {
    const r = results[i];
    if (!r || r.kind === 'budget') return;
    judged++;
    if (r.kind === 'error') return void errors.push(r.error);
    const key = known.get(entry.key);
    const wasAlerting = key?.state === 'alerting';
    if (r.kind === 'skipped' && wasAlerting) {
      // A missing $item field means the check no longer applies; otherwise the state holds for one cooldown.
      const stale = !key.lastAlertAt || now.getTime() - new Date(key.lastAlertAt).getTime() >= cooldownMs;
      if (r.fieldMissing || stale) dropped.add(entry.key);
      return;
    }
    if (r.kind === 'ok') {
      fine++;
      if (wasAlerting) {
        recovered.push(entry.key);
        recoveredLines.push(itemLine(entry, null));
      }
      return;
    }
    if (r.kind !== 'alert') return;
    alerting++;
    alertedData.push(r.data);
    if (!wasAlerting) {
      alertWrites.set(entry.key, now);
      failing.push(itemLine(entry, r.values));
    } else if (!key.lastAlertAt || now.getTime() - new Date(key.lastAlertAt).getTime() >= cooldownMs) {
      alertWrites.set(entry.key, key.firstAlertAt ? new Date(key.firstAlertAt) : now);
      still.push(itemLine(entry, r.values));
    } else {
      heldBack.push(entry.key);
    }
  });

  // Every item failing is the watch failing (a broken tool, no AI model); single items failing are reported per item.
  const error = judged > 0 && errors.length === judged ? errors[0]! : null;
  const consecutiveErrors = error ? watch.consecutiveErrors + 1 : judged === 0 ? watch.consecutiveErrors : 0;
  const streak = consecutiveErrors >= ERROR_STREAK;
  const outcome: WatchOutcome = alerting ? 'alert' : error ? 'error' : recovered.length ? 'recovered' : fine ? 'ok' : 'skipped';
  const values = {
    items: items.length,
    checked: judged,
    alerting,
    alerted: [...alertWrites.keys()].slice(0, EVENT_LINES_MAX).map((key) => ({ key, label: itemLine(slice.find((s) => s.key === key)!, null).label })),
    recovered: recovered.length,
    errors: errors.length,
    notReached: slice.length - judged,
    rotation: { start: startIndex, runs: rotationRuns, complete: reachedEnd },
    new: fresh.length,
  };
  const observation = {
    items: slice.flatMap((entry, i) => {
      const r = results[i];
      if (!r || r.kind === 'budget') return [];
      return [r.kind === 'error' ? { key: entry.key, outcome: 'error', error: r.error, data: r.data } : { key: entry.key, outcome: r.kind, values: r.values, data: r.data }];
    }),
  };

  const finished = await finish(
    { state: streak ? 'error' : 'ok', consecutiveErrors, nextRunAt: next, ...(alertWrites.size ? { lastAlertAt: now } : {}) },
    { outcome, values, observation, error: error ?? (budgetSpent ? BUDGET_EXHAUSTED_RUN : null) },
    {
      alerted: [...alertWrites].map(([key, firstAlertAt]) => ({ key, firstAlertAt })),
      seen: heldBack,
      checked,
      recovered,
      present: items.map((i) => i.key).filter((k) => !dropped.has(k)),
      foreachState,
      stateFromKeys: !streak,
    },
  );
  if (!finished) return null;
  const { run, applied } = finished;
  if (!applied) return run;

  const link = linkFor(run);
  const notified: NotifyResult[] = [];
  const kind: WatchNotifyKind | null = failing.length ? 'alert' : still.length ? 'reminder' : recoveredLines.length ? 'recovered' : null;
  if (kind) {
    const detail: WatchNotifyDetail = {
      reading,
      values: null,
      link,
      items: { total: items.length, failing: group(failing), still: group(still), recovered: group(recoveredLines) },
    };
    if (spec.notify.explain && kind !== 'recovered') {
      const text = await explain(deps.llm, { watchName: watch.name, reading, values, data: alertedData, tools: readTools, context: await context() });
      detail.explanation = text === null ? null : redactAiText(text);
    }
    notified.push(...(await deps.notify(watch, kind, detail)));
  }
  if (error && consecutiveErrors === ERROR_STREAK) notified.push(...(await deps.notify(watch, 'error', { reading, values: null, link })));
  if (warnCoverage) {
    const { subject, body } = coverageMessage(watch, { total: items.length, perRun: done, runs: runsNeeded, slow, truncated: listTruncated, tool: forEach.tool });
    await col.notifyOwner(watch, subject, body).catch(() => undefined);
  }
  return record(run, notified);
}
