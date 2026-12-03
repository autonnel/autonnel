import { createLogger } from '@/lib/logger';
import { runWithContext } from '@/lib/tenant/context';
import type { Principal } from '@/modules/shared-kernel/principal';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';
import { capToolResult, type AgentTool } from '../loop';
import type { WatchLlm } from './llm-judge';
import { redactAiText, stripNotified, stripUrls } from './redact';
import { resolveWatchArgs } from './macros';
import {
  ERROR_STREAK,
  explain,
  judgeOnce,
  ownerContext,
  type WatchMemoryLoader,
  observeOnce,
  OBSERVATION_MAX_BYTES,
  OBSERVE_TIMEOUT_MS,
  PAUSED_NO_OWNER,
  PAUSED_NO_SCHEDULE,
  PAUSED_NO_WATCHES,
  pausedMissingTool,
  TOOL_FAILED,
} from './judge-once';
import { renderWatchMessage, type WatchNotifyDetail, type WatchNotifyKind } from './notify';
import type { WatchRepository } from './repository';
import type { RuleValue } from './rule';
import { nextRun } from './schedule';
import { describeJudge, isEventWatch, watchTimezone } from './spec';
import { runEventWatch, type EventWatchDeps } from './event-runner';
import { runCollectionWatch, type CollectionWatchDeps } from './foreach-runner';
import type { NotifyResult, WatchOutcome, WatchRunView, WatchState, WatchView } from './types';

const log = createLogger('AgentWatches');

export { ERROR_STREAK, OBSERVATION_MAX_BYTES, OBSERVE_TIMEOUT_MS, PAUSED_NO_OWNER, PAUSED_NO_SCHEDULE, PAUSED_NO_WATCHES, TOOL_FAILED };

export interface WatchRunDeps {
  repository: Pick<WatchRepository, 'finishRun' | 'setRunNotified' | 'lastDecisiveOutcome'>;
  tenantId: string;
  principalFor(userId: string): Promise<Principal | null>;
  toolsFor(principal: Principal): Promise<AgentTool[]>;
  notify(watch: WatchView, kind: WatchNotifyKind, detail: WatchNotifyDetail): Promise<NotifyResult[]>;
  notifyAdmins(subject: string, body: string): Promise<void>;
  llm?: WatchLlm;
  notifyBudgetExhausted?: () => Promise<void>;
  // The owner's memory and notes, given to AI investigations and explanations.
  memory?: WatchMemoryLoader;
  toolTimeoutMs?: number;
  // Epoch ms. An event or collection run that reaches it before finishing stops without writing anything: its claim
  // lapses and the watch stays due, so it never stops between the finish and the notification.
  deadline?: number;
  events?: EventWatchDeps;
  collections?: CollectionWatchDeps;
  // Called with the watch as claimed once a run is recorded; best effort.
  afterRun?: (watch: WatchView, run: WatchRunView, now: Date) => Promise<unknown>;
}

function windowOf(argsList: Record<string, unknown>[]): string | null {
  for (const args of argsList) {
    const start = typeof args.startDate === 'string' ? args.startDate : null;
    const end = typeof args.endDate === 'string' ? args.endDate : null;
    if (start && end) return start === end ? start : `${start} to ${end}`;
    if (start || end) return (start ?? end)!;
  }
  return null;
}

type Plan = {
  outcome: WatchOutcome;
  state: WatchState;
  consecutiveErrors: number;
  lastAlertAt?: Date;
  pausedReason?: string;
  notify?: WatchNotifyKind;
  values: Record<string, RuleValue | boolean> | null;
  observation: unknown;
  error: string | null;
  window: string | null;
};

export async function runWatch(watch: WatchView, deps: WatchRunDeps, now: Date): Promise<WatchRunView | null> {
  const run = isEventWatch(watch.spec)
    ? await runEventWatch(watch, deps, now)
    : watch.spec.forEach
      ? await runCollectionWatch(watch, deps, now)
      : await runScheduledWatch(watch, deps, now);
  if (run && deps.afterRun) {
    try {
      await deps.afterRun(watch, run, now);
    } catch (error) {
      log.error('watch after-run hook failed', { watchId: watch.id, error });
    }
  }
  return run;
}

async function runScheduledWatch(watch: WatchView, deps: WatchRunDeps, now: Date): Promise<WatchRunView | null> {
  const started = Date.now();
  const spec = watch.spec;
  const judge = spec.judge;
  const reading = describeJudge(spec);
  const next = spec.schedule ? nextRun(spec.schedule.cron, spec.schedule.timezone, now) : null;

  const paused = (reason: string): Plan => ({
    outcome: 'paused',
    state: 'paused',
    consecutiveErrors: watch.consecutiveErrors,
    pausedReason: reason,
    values: null,
    observation: null,
    error: reason,
    window: null,
  });

  let readTools: AgentTool[] = [];
  const context = ownerContext(deps.memory, watch);
  const plan = await (async (): Promise<Plan> => {
    if (!next) return paused(PAUSED_NO_SCHEDULE);
    const principal = await deps.principalFor(watch.ownerId);
    if (!principal) return paused(PAUSED_NO_OWNER);
    if (!principal.permissions.has(toFeatureKey('AGENT_WATCHES'))) return paused(PAUSED_NO_WATCHES);
    const tools = await deps.toolsFor(principal);
    const byName = new Map(tools.map((t) => [t.name, t]));
    const missing = spec.observe.find((s) => !byName.has(s.tool));
    if (missing) return paused(pausedMissingTool(missing.tool));

    const failed = (error: string, observation: unknown, window: string | null): Plan => {
      const consecutiveErrors = watch.consecutiveErrors + 1;
      return {
        outcome: 'error',
        state: consecutiveErrors >= ERROR_STREAK ? 'error' : watch.state,
        consecutiveErrors,
        notify: consecutiveErrors === ERROR_STREAK ? 'error' : undefined,
        values: null,
        observation,
        error,
        window,
      };
    };

    readTools = tools
      .filter((t) => t.kind === 'read')
      .map((t) => ({ ...t, run: (args: unknown) => runWithContext({ tenantId: deps.tenantId, principal }, () => t.run(args)) }));

    const writeStep = spec.observe.find((s) => byName.get(s.tool)!.kind !== 'read');
    if (writeStep) return failed(`Watch tools must be read-only: ${writeStep.tool} changes data.`, null, null);

    const observed = await observeOnce({
      watchId: watch.id,
      steps: spec.observe,
      argsFor: (step) => resolveWatchArgs(step.args, now, watchTimezone(spec)),
      byName,
      tenantId: deps.tenantId,
      principal,
      timeoutMs: deps.toolTimeoutMs,
    });
    const data = observed.data;
    if (!observed.ok) return failed(observed.error, Object.keys(data).length ? data : null, windowOf(observed.resolvedArgs));
    const window = windowOf(observed.resolvedArgs);
    // An error streak hides whether the rule was firing before it; the last decisive run tells.
    const alertingBeforeErrors = async () =>
      watch.state === 'error' && (await deps.repository.lastDecisiveOutcome(watch.id)) === 'alert';
    // The tools answered, so the error streak ends even when the rule cannot be judged.
    const priorState: WatchState = watch.state === 'error' ? ((await alertingBeforeErrors()) ? 'alerting' : 'ok') : watch.state;
    const unchanged = { state: priorState, consecutiveErrors: 0, observation: data, error: null, window };

    const judged = await judgeOnce(judge, data, { llm: deps.llm, notifyBudgetExhausted: deps.notifyBudgetExhausted, readTools, context });
    if (judged.kind === 'failed') return failed(judged.error, data, window);
    if (judged.kind === 'skipped') return { ...unchanged, outcome: 'skipped', values: judged.values, error: judged.error ?? null };
    const result = judged.alert;
    const values = judged.values;

    const base = { consecutiveErrors: 0, observation: data, error: null, window, values };
    const wasAlerting = priorState === 'alerting';
    if (result) {
      if (!wasAlerting) return { ...base, outcome: 'alert', state: 'alerting', lastAlertAt: now, notify: 'alert' };
      const last = watch.lastAlertAt ? new Date(watch.lastAlertAt).getTime() : null;
      const due = last === null || now.getTime() - last >= spec.cooldownMinutes * 60_000;
      return due
        ? { ...base, outcome: 'alert', state: 'alerting', lastAlertAt: now, notify: 'reminder' }
        : { ...base, outcome: 'alert', state: 'alerting' };
    }
    return wasAlerting
      ? { ...base, outcome: 'recovered', state: 'ok', notify: 'recovered' }
      : { ...base, outcome: 'ok', state: 'ok' };
  })();

  const finished = await deps.repository.finishRun(
    watch.id,
    {
      state: plan.state,
      consecutiveErrors: plan.consecutiveErrors,
      lastRunAt: now,
      nextRunAt: next ?? now,
      ...(plan.lastAlertAt ? { lastAlertAt: plan.lastAlertAt } : {}),
      ...(plan.pausedReason ? { pausedReason: plan.pausedReason } : {}),
    },
    {
      startedAt: now.toISOString(),
      ms: Date.now() - started,
      outcome: plan.outcome,
      values: plan.values,
      observation: plan.observation == null ? null : capToolResult(plan.observation, OBSERVATION_MAX_BYTES),
      error: plan.error ? stripUrls(plan.error) : null,
      notified: null,
    },
  );
  if (!finished) return null;
  const { run, applied } = finished;

  const link = watch.linkOrigin ? `${watch.linkOrigin.replace(/\/+$/, '')}/agent/alerts/${run.id}` : null;
  const detail: WatchNotifyDetail = { reading, values: plan.values, link, window: plan.window, reason: plan.pausedReason ?? null };

  if (plan.outcome === 'paused') {
    if (applied && watch.state !== 'paused') {
      const { subject, body } = renderWatchMessage(watch, 'paused', detail);
      await deps.notifyAdmins(subject, body);
    }
    return run;
  }

  if (!plan.notify || !applied) return run;
  if (spec.notify.explain && (plan.notify === 'alert' || plan.notify === 'reminder')) {
    const explanation = await explain(deps.llm, { watchName: watch.name, reading, values: plan.values, data: plan.observation, tools: readTools, context: await context() });
    detail.explanation = explanation === null ? null : redactAiText(explanation);
  }
  const notified = stripNotified(await deps.notify(watch, plan.notify, detail));
  await deps.repository.setRunNotified(run.id, notified);
  return { ...run, notified };
}
