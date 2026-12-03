import { runWithContext } from '@/lib/tenant/context';
import type { Principal } from '@/modules/shared-kernel/principal';
import { createLogger } from '@/lib/logger';
import { BUDGET_EXHAUSTED_RUN } from '../budget';
import { ToolAccessError, type AgentTool } from '../loop';
import { NO_MODEL_ERROR, type WatchLlm, type WatchMemory } from './llm-judge';
import type { WatchView } from './types';
import { redactAiText } from './redact';
import { evaluate, resolvePath, type RuleValue } from './rule';
import { EVENT_ROOT, ITEM_ROOT, type WatchSpec } from './spec';

export const OBSERVE_TIMEOUT_MS = 20_000;
export const OBSERVATION_MAX_BYTES = 16 * 1024;
export const ERROR_STREAK = 3;
export const TOOL_FAILED = 'The tool failed.';

export const PAUSED_NO_OWNER = 'The owner is no longer an active member.';
export const PAUSED_NO_WATCHES = 'The owner no longer has the Agent: Watches permission.';
export const PAUSED_NO_SCHEDULE = 'Schedule has no next run.';
export const pausedMissingTool = (tool: string) => `The owner can no longer use ${tool}.`;

const log = createLogger('AgentWatches:run');

class ObserveError extends Error {}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ObserveError(`${label} timed out after ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export type ObserveStep = WatchSpec['observe'][number];

export type Observed =
  | { ok: true; data: Record<string, unknown>; resolvedArgs: Record<string, unknown>[] }
  | { ok: false; error: string; data: Record<string, unknown>; resolvedArgs: Record<string, unknown>[] };

export async function observeOnce(input: {
  watchId: string;
  steps: ObserveStep[];
  argsFor(step: ObserveStep): Record<string, unknown>;
  byName: Map<string, AgentTool>;
  tenantId: string;
  principal: Principal;
  timeoutMs?: number;
  data?: Record<string, unknown>;
  // A skipped step is not run and observes null.
  skip?(step: ObserveStep): boolean;
}): Promise<Observed> {
  const data: Record<string, unknown> = { ...(input.data ?? {}) };
  const resolvedArgs: Record<string, unknown>[] = [];
  for (const step of input.steps) {
    if (input.skip?.(step)) {
      data[step.id] = null;
      continue;
    }
    const args = input.argsFor(step);
    resolvedArgs.push(args);
    const tool = input.byName.get(step.tool)!;
    try {
      data[step.id] = await withTimeout(
        runWithContext({ tenantId: input.tenantId, principal: input.principal }, () => tool.run(args)),
        input.timeoutMs ?? OBSERVE_TIMEOUT_MS,
        `${step.id} (${step.tool})`,
      );
    } catch (err) {
      // Tools from buildAgentTools raise ToolAccessError for user-facing failures; anything else may hold secrets.
      if (!(err instanceof ObserveError || err instanceof ToolAccessError)) {
        log.error('watch observe failed', { watchId: input.watchId, step: step.id, tool: step.tool, error: err });
      }
      const error =
        err instanceof ObserveError ? err.message : `${step.id} (${step.tool}): ${err instanceof ToolAccessError ? err.message : TOOL_FAILED}`;
      return { ok: false, error, data, resolvedArgs };
    }
  }
  return { ok: true, data, resolvedArgs };
}

export type JudgeValues = Record<string, RuleValue | boolean>;

export type Judged =
  | { kind: 'skipped'; values: JudgeValues | null; budget?: true; error?: string }
  | { kind: 'failed'; error: string }
  | { kind: 'result'; alert: boolean; values: JudgeValues };

// One evaluation of the judge over `data` (observe results, plus `event` or `item` for event and collection watches).
export async function judgeOnce(
  judge: WatchSpec['judge'],
  data: Record<string, unknown>,
  ctx: { llm?: WatchLlm; notifyBudgetExhausted?: () => Promise<void>; readTools: AgentTool[]; context?: () => Promise<WatchMemory | undefined> },
): Promise<Judged> {
  const minSample = judge.tier === 'C' ? undefined : judge.minSample;
  if (minSample) {
    const sample = resolvePath(minSample.path, data);
    if (typeof sample !== 'number' || !Number.isFinite(sample) || sample < minSample.min) {
      return { kind: 'skipped', values: { [minSample.path]: typeof sample === 'number' && Number.isFinite(sample) ? sample : null } };
    }
  }

  let result: boolean | null;
  let values: JudgeValues;
  if (judge.tier === 'A') {
    ({ result, values } = evaluate(judge.rule, data));
  } else {
    const bData = (ids: string[]) => {
      const keys = [...[EVENT_ROOT, ITEM_ROOT].filter((root) => Object.hasOwn(data, root)), ...ids];
      return Object.fromEntries(keys.map((id) => [id, data[id]]));
    };
    const judged = !ctx.llm
      ? ({ kind: 'no-model' } as const)
      : judge.tier === 'B'
        ? await ctx.llm.judge({ tier: 'B', question: judge.question, data: bData(judge.observeIds) })
        : await ctx.llm.judge({ tier: 'C', task: judge.task, tools: ctx.readTools, data, context: await ctx.context?.() });
    if (judged.kind === 'over-budget') {
      await ctx.notifyBudgetExhausted?.().catch((error) => log.error('budget notice failed', { error }));
      return { kind: 'skipped', values: null, budget: true, error: BUDGET_EXHAUSTED_RUN };
    }
    if (judged.kind === 'no-model') return { kind: 'failed', error: NO_MODEL_ERROR };
    if (judged.kind === 'failed') return { kind: 'failed', error: judged.error };
    result = judged.alert;
    values = { verdict: judged.alert, reason: judged.reason === null ? null : redactAiText(judged.reason) };
  }
  return result === null ? { kind: 'skipped', values } : { kind: 'result', alert: result, values };
}

// Read once per run and only when an AI step needs it; a failure leaves the AI without memory, not the run without a result.
export type WatchMemoryLoader = (watch: Pick<WatchView, 'id' | 'ownerId' | 'goalId'>) => Promise<WatchMemory | undefined>;

export function ownerContext(memory: WatchMemoryLoader | undefined, watch: Pick<WatchView, 'id' | 'ownerId' | 'goalId'>): () => Promise<WatchMemory | undefined> {
  let loaded: Promise<WatchMemory | undefined> | undefined;
  return () =>
    (loaded ??= memory
      ? memory(watch).catch((error) => {
          log.error('watch owner memory not read', { error });
          return undefined;
        })
      : Promise.resolve(undefined));
}

export async function explain(llm: WatchLlm | undefined, input: Parameters<WatchLlm['explain']>[0]): Promise<string | null> {
  if (!llm) return null;
  try {
    return await llm.explain(input);
  } catch (error) {
    log.error('watch explanation failed', { error });
    return null;
  }
}
