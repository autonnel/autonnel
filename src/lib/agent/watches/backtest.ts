import { triggerActionsForPattern } from '@/lib/audit/actions';
import type { AuditHistoryQuery } from '@/lib/audit/repository';
import type { AuditEntryView } from '@/lib/audit/types';
import type { AgentTool } from '../loop';
import { usesDateMacro, usesTodayMacro } from './dates';
import { watchKeyFor } from './keys';
import { eventJudgeData, itemMacroMissing, resolveWatchArgs } from './macros';
import { evaluate, resolvePath, type RuleValue } from './rule';
import { localParts, nextRun } from './schedule';
import { EVENT_ROOT, ITEM_ROOT, isEventWatch, watchTimezone, type EventWatchSpec, type WatchSpec } from './spec';

export const BACKTEST_TOOLS = new Set(['query_metric', 'get_payment_health', 'get_ad_spend', 'list_dispatches']);
export const BACKTEST_DAYS = 30;
export const BACKTEST_CONCURRENCY = 4;
export const BACKTEST_BUDGET_MS = 30_000;
export const BACKTEST_NOTE = 'Evaluated at the first scheduled run of each of the last 30 days.';
export const BACKTEST_CACHE_TTL_MS = 10 * 60_000;
export const BACKTEST_CACHE_MAX = 50;
export const NO_BACKTEST_NOTE = 'No backtest: these observations have no history.';
export const NO_AI_BACKTEST_NOTE = 'No backtest: this watch is judged by AI.';
export const NO_FOREACH_BACKTEST_NOTE = 'No backtest: this watch checks a changing set of items.';
export const EVENT_BACKTEST_MAX = 500;
export const EVENT_BACKTEST_NOTE = 'Replayed the changes that matched the trigger in the last 30 days.';
export const NO_EVENT_HISTORY = 'No change matched the trigger in the last 30 days.';

// The audit entries a user may read, newest first.
export type EventHistory = (query: AuditHistoryQuery) => Promise<AuditEntryView[]>;

export interface BacktestResult {
  supported: boolean;
  partial: boolean;
  note: string;
  evaluations: number;
  alerts: string[];
  skipped: number;
  errors: number;
  // Event watches: how many changes were replayed, and how many alerts the per-change cooldown held back.
  events?: { matched: number; capped: boolean; heldBack: number };
}

export interface Judgement {
  outcome: 'alert' | 'ok' | 'skipped' | 'error';
  values: Record<string, RuleValue>;
  error?: string;
  cause?: unknown;
}

export type Call = (tool: AgentTool, args: Record<string, unknown>) => Promise<unknown>;

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export type Observed =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; error: string; cause?: unknown };

export async function observeAt(
  spec: WatchSpec,
  tools: Map<string, AgentTool>,
  at: Date,
  call: Call = (tool, args) => tool.run(args),
  entry?: AuditEntryView,
  item?: Record<string, unknown>,
): Promise<Observed> {
  const data: Record<string, unknown> = { ...(entry ? { [EVENT_ROOT]: eventJudgeData(entry) } : {}), ...(item ? { [ITEM_ROOT]: item } : {}) };
  for (const step of spec.observe) {
    const tool = tools.get(step.tool);
    if (!tool) return { ok: false, error: `${step.tool} is not available.` };
    if (item && itemMacroMissing(step.args, item)) {
      data[step.id] = null;
      continue;
    }
    try {
      data[step.id] = await call(tool, resolveWatchArgs(step.args, at, watchTimezone(spec), entry, item));
    } catch (cause) {
      return { ok: false, error: `${step.id} (${step.tool}): ${errorText(cause)}`, cause };
    }
  }
  return { ok: true, data };
}

// The values to record when the sample is too small, or null when the run may go on.
export function sampleTooSmall(spec: WatchSpec, data: Record<string, unknown>): Record<string, RuleValue> | null {
  const minSample = spec.judge.tier === 'C' ? undefined : spec.judge.minSample;
  if (!minSample) return null;
  const sample = resolvePath(minSample.path, data);
  if (typeof sample === 'number' && Number.isFinite(sample) && sample >= minSample.min) return null;
  return { [minSample.path]: typeof sample === 'number' && Number.isFinite(sample) ? sample : null };
}

// Same decision order as the runner: observe, minSample, then the rule. Tier A only.
export async function judgeAt(
  spec: WatchSpec,
  tools: Map<string, AgentTool>,
  at: Date,
  call?: Call,
  entry?: AuditEntryView,
  item?: Record<string, unknown>,
): Promise<Judgement> {
  const judge = spec.judge;
  if (judge.tier !== 'A') throw new Error(`Tier ${judge.tier} watches are judged by AI, not by a rule.`);
  const observed = await observeAt(spec, tools, at, call, entry, item);
  if (!observed.ok) return { outcome: 'error', values: {}, error: observed.error, cause: observed.cause };
  const small = sampleTooSmall(spec, observed.data);
  if (small) return { outcome: 'skipped', values: small };
  const { result, values } = evaluate(judge.rule, observed.data);
  return { outcome: result === null ? 'skipped' : result ? 'alert' : 'ok', values };
}

const localDate = (at: Date, timezone: string) => {
  const p = localParts(at, timezone);
  return new Date(Date.UTC(p.year, p.month - 1, p.day)).toISOString().slice(0, 10);
};

function startOfLocalDay(date: string, timezone: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const target = Date.UTC(y, m - 1, d);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const p = localParts(new Date(guess), timezone);
    guess -= Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - target;
  }
  return new Date(guess);
}

// The first scheduled run of each of the last `days` local days ending with today, up to now.
export function pastRuns(cron: string, timezone: string, now: Date, days = BACKTEST_DAYS): Array<{ date: string; at: Date }> {
  const { year, month, day } = localParts(now, timezone);
  const runs: Array<{ date: string; at: Date }> = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = new Date(Date.UTC(year, month - 1, day - i)).toISOString().slice(0, 10);
    const at = nextRun(cron, timezone, new Date(startOfLocalDay(date, timezone).getTime() - 1));
    if (at && at.getTime() <= now.getTime() && localDate(at, timezone) === date) runs.push({ date, at });
  }
  return runs;
}

export const TODAY_NOTE = "Uses today's partial data; the backtest checks only the first run of each day.";
export const NO_USABLE_HISTORY = 'No usable history: every run was skipped or failed.';
const DATES_SHOWN = 10;

export function usesPartialToday(spec: WatchSpec): boolean {
  return spec.observe.some((s) => BACKTEST_TOOLS.has(s.tool) && usesTodayMacro(s.args));
}

export function backtestSummary(result: BacktestResult, spec: WatchSpec): string {
  const today = usesPartialToday(spec) ? ` ${TODAY_NOTE}` : '';
  if (!result.supported) return result.note + today;
  const { evaluations: n, skipped, errors, alerts, events } = result;
  const capped = events?.capped ? ` Only the newest ${EVENT_BACKTEST_MAX} matching changes were replayed.` : '';
  const partial = result.partial ? ` (${result.note})` : '';
  if (events && events.matched === 0) return NO_EVENT_HISTORY;
  if (skipped + errors === n) return NO_USABLE_HISTORY + partial + capped + today;
  const unit = events ? `matching change${n === 1 ? '' : 's'}` : 'runs';
  const held = events?.heldBack ? `; ${events.heldBack} more held back by the per-change cooldown` : '';
  const counts = `in ${n} ${unit} (${skipped} skipped: sample too small or missing data; ${errors} error${errors === 1 ? '' : 's'}${held})`;
  if (alerts.length === 0) return `would not have alerted ${counts}${partial}${capped}${today}`;
  const times = alerts.length === 1 ? '1 time' : `${alerts.length} times`;
  const more = alerts.length > DATES_SHOWN ? `, and ${alerts.length - DATES_SHOWN} more` : '';
  return `would have alerted ${times} ${counts}: ${alerts.slice(0, DATES_SHOWN).join(', ')}${more}${partial}${capped}${today}`;
}

// An event watch replays its matching changes; observe steps then need history (a backtestable tool with a date).
export function backtestSupported(spec: WatchSpec): boolean {
  if (spec.forEach) return false;
  if (isEventWatch(spec)) {
    return (
      spec.judge.tier === 'A' &&
      (spec.observe.length === 0 || (spec.observe.every((s) => BACKTEST_TOOLS.has(s.tool)) && spec.observe.some((s) => usesDateMacro(s.args))))
    );
  }
  return (
    !!spec.schedule &&
    spec.judge.tier === 'A' &&
    spec.observe.every((s) => BACKTEST_TOOLS.has(s.tool)) &&
    spec.observe.some((s) => usesDateMacro(s.args))
  );
}

class BudgetExceeded extends Error {}

type BacktestOptions = { budgetMs?: number; clock?: () => number; history?: EventHistory };

interface Point {
  label: string;
  at: Date;
  entry?: AuditEntryView;
}

const unsupported = (note: string): BacktestResult => ({ supported: false, partial: false, note, evaluations: 0, alerts: [], skipped: 0, errors: 0 });

// Evaluates the points within the budget; a point not reached is left out of the results.
async function replay(spec: WatchSpec, byName: Map<string, AgentTool>, points: Point[], budgetMs: number, clock: () => number) {
  const started = clock();
  const remaining = () => budgetMs - (clock() - started);
  const cache = new Map<string, Promise<unknown>>();
  const cachedCall: Call = (tool, args) => {
    const key = `${tool.name}:${JSON.stringify(args)}`;
    let pending = cache.get(key);
    if (!pending) {
      pending = Promise.resolve().then(() => tool.run(args));
      cache.set(key, pending);
    }
    const left = remaining();
    if (left <= 0) return Promise.reject(new BudgetExceeded());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new BudgetExceeded()), left);
    });
    return Promise.race([pending, timeout]).finally(() => clearTimeout(timer));
  };

  const results: Array<{ point: Point; outcome: Judgement['outcome'] }> = [];
  let partial = false;
  let next = 0;
  const worker = async () => {
    while (next < points.length && !partial) {
      if (remaining() <= 0) {
        partial = true;
        break;
      }
      const point = points[next++];
      const judged = await judgeAt(spec, byName, point.at, cachedCall, point.entry);
      if (judged.cause instanceof BudgetExceeded) {
        partial = true;
        break;
      }
      results.push({ point, outcome: judged.outcome });
    }
  };
  await Promise.all(Array.from({ length: BACKTEST_CONCURRENCY }, worker));
  return { results, partial };
}

const count = (results: Array<{ outcome: Judgement['outcome'] }>, outcome: Judgement['outcome']) => results.filter((r) => r.outcome === outcome).length;

const pad2 = (n: number) => String(n).padStart(2, '0');
const localStamp = (at: Date, timezone: string) => {
  const p = localParts(at, timezone);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}`;
};

// The changes of the last 30 days an event watch would have read.
export function historyQuery(spec: EventWatchSpec, now: Date, limit: number): AuditHistoryQuery {
  const events = spec.trigger.events;
  return {
    actions: [...new Set(events.actions.flatMap(triggerActionsForPattern))],
    entityType: events.entityType,
    entityIds: events.entityIds,
    since: new Date(now.getTime() - BACKTEST_DAYS * 24 * 60 * 60_000),
    limit,
  };
}

async function eventBacktest(
  spec: EventWatchSpec,
  byName: Map<string, AgentTool>,
  now: Date,
  timezone: string,
  history: EventHistory,
  budgetMs: number,
  clock: () => number,
): Promise<BacktestResult> {
  const entries = await history(historyQuery(spec, now, EVENT_BACKTEST_MAX));
  const ordered = [...entries].sort((a, b) => (BigInt(a.seq) < BigInt(b.seq) ? -1 : 1));
  const points = ordered.map((entry) => ({ label: localStamp(new Date(entry.occurredAt), timezone), at: new Date(entry.occurredAt), entry }));
  const { results, partial } = await replay(spec, byName, points, budgetMs, clock);

  // Same per-change cooldown as the runner: a change to an entity that alerted within the cooldown is held back.
  const cooldownMs = spec.cooldownMinutes * 60_000;
  const lastAlert = new Map<string, number>();
  const alerts: string[] = [];
  let heldBack = 0;
  for (const { point } of results.filter((r) => r.outcome === 'alert').sort((a, b) => (BigInt(a.point.entry!.seq) < BigInt(b.point.entry!.seq) ? -1 : 1))) {
    const key = watchKeyFor(point.entry!);
    const last = lastAlert.get(key);
    if (last !== undefined && point.at.getTime() - last < cooldownMs) {
      heldBack++;
      continue;
    }
    lastAlert.set(key, point.at.getTime());
    alerts.push(point.label);
  }
  const note = partial
    ? `${EVENT_BACKTEST_NOTE} Stopped at the ${Math.round(budgetMs / 1000)} s limit: only ${results.length} of ${points.length} changes were evaluated.`
    : EVENT_BACKTEST_NOTE;
  return {
    supported: true,
    partial,
    note,
    evaluations: results.length,
    alerts: alerts.sort(),
    skipped: count(results, 'skipped'),
    errors: count(results, 'error'),
    events: { matched: entries.length, capped: entries.length >= EVENT_BACKTEST_MAX, heldBack },
  };
}

export async function backtest(
  spec: WatchSpec,
  tools: AgentTool[],
  now: Date,
  timezone: string,
  opts: BacktestOptions = {},
): Promise<BacktestResult> {
  if (spec.forEach) return unsupported(NO_FOREACH_BACKTEST_NOTE);
  if (spec.judge.tier !== 'A') return unsupported(NO_AI_BACKTEST_NOTE);
  const byName = new Map(tools.map((t) => [t.name, t]));
  if (!backtestSupported(spec) || spec.observe.some((s) => !byName.has(s.tool))) return unsupported(NO_BACKTEST_NOTE);
  const budgetMs = opts.budgetMs ?? BACKTEST_BUDGET_MS;
  const clock = opts.clock ?? Date.now;

  if (isEventWatch(spec)) {
    if (!opts.history) return unsupported(NO_BACKTEST_NOTE);
    return eventBacktest(spec, byName, now, timezone, opts.history, budgetMs, clock);
  }

  const runs = pastRuns(spec.schedule!.cron, timezone, now);
  const { results, partial } = await replay(spec, byName, runs.map((r) => ({ label: r.date, at: r.at })), budgetMs, clock);
  const note = partial
    ? `${BACKTEST_NOTE} Stopped at the ${Math.round(budgetMs / 1000)} s limit: only ${results.length} of ${runs.length} runs were evaluated.`
    : BACKTEST_NOTE;
  return {
    supported: true,
    partial,
    note,
    evaluations: results.length,
    alerts: results.filter((r) => r.outcome === 'alert').map((r) => r.point.label).sort(),
    skipped: count(results, 'skipped'),
    errors: count(results, 'error'),
  };
}

const resultCache = new Map<string, { at: number; result: Promise<BacktestResult> }>();

export function clearBacktestCache(): void {
  resultCache.clear();
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

// Reused by the save or update preview after draft_watch, so one turn pays for the backtest once.
export async function cachedBacktest(
  scope: string,
  spec: WatchSpec,
  tools: AgentTool[],
  now: Date,
  opts: BacktestOptions = {},
): Promise<BacktestResult> {
  const key = `${scope}|${localDate(now, watchTimezone(spec))}|${canonical(spec)}`;
  const hit = resultCache.get(key);
  if (hit && now.getTime() - hit.at < BACKTEST_CACHE_TTL_MS) return hit.result;
  const result = backtest(spec, tools, now, watchTimezone(spec), opts);
  resultCache.delete(key);
  while (resultCache.size >= BACKTEST_CACHE_MAX) resultCache.delete(resultCache.keys().next().value!);
  resultCache.set(key, { at: now.getTime(), result });
  const evict = () => {
    if (resultCache.get(key)?.result === result) resultCache.delete(key);
  };
  // Only clean, complete results are reused; a partial or errored one is retried next time.
  result.then((r) => {
    if (r.partial || r.errors > 0) evict();
  }, evict);
  return result;
}
