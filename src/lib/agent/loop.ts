import type { LanguageModel, ModelMessage, ToolSet } from 'ai';
import type { ZodType } from 'zod';
import type { AgentEvent } from '@/lib/ai/agent';
import type { ActionPreview, AgentActionView, ChatTurn, ToolTrace } from './types';
import type { RunScoped } from './scope';

export const MAX_STEPS = 12;
export const BUDGET_MS = 180_000;
// Past this share of the budget no new tool step starts, so the turn ends with an answer instead of a cut.
const SOFT_BUDGET_SHARE = 0.7;
export const MAX_TOOL_BYTES = 8 * 1024;

export interface AgentTool {
  name: string;
  description: string;
  inputSchema: ZodType;
  run(args: unknown): Promise<unknown>;
  kind?: 'read' | 'write';
  title?: string;
  preview?: (args: unknown) => Promise<ActionPreview>;
  destructive?: boolean;
  // A write the policy lets the assistant make without a card; false (or a failure) proposes one.
  autoApply?: (args: unknown) => Promise<boolean>;
}

export type AgentLoopEvent =
  | AgentEvent
  | { type: 'confirm'; action: AgentActionView }
  | { type: 'applied'; action: AgentActionView };

export const MAX_AUTO_APPLIED = 5;
export const AUTO_APPLY_LIMIT_ERROR = `At most ${MAX_AUTO_APPLIED} changes can be applied directly in one turn. Stop here and tell the user what you changed.`;
const APPLIED_NOTE = 'Applied directly under the goal policy (no card). Tell the user what you changed.';

export type ApplyOutcome = { ok: true; result: unknown } | { ok: false; error: string };
export type ApplyWrite = (tool: AgentTool, args: unknown) => Promise<{ action: AgentActionView; outcome: ApplyOutcome } | { error: string }>;

export const ONE_CHANGE_ERROR = 'Only one change can be proposed at a time. Wait for the user to run or cancel the first one.';
const NO_CHANGES_ERROR = 'Changes are not available here';
const AWAITING_NOTE = 'The change has NOT been made. The user must click Run on the card. Stop here and wait.';

// Same text for "does not exist" and "not yours", so ids cannot be probed through the model.
export class ToolAccessError extends Error {
  constructor(message = 'Not found, or outside what you can see') {
    super(message);
    this.name = 'ToolAccessError';
  }
}

export interface AgentLoopOptions {
  model: LanguageModel;
  system: string;
  messages: ChatTurn[];
  tools: AgentTool[];
  onEvent: (event: AgentLoopEvent) => void;
  signal?: AbortSignal;
  maxSteps?: number;
  budgetMs?: number;
  softBudgetMs?: number;
  runScoped?: RunScoped;
  onToolError?: (tool: string, error: unknown) => void;
  proposeWrite?: (tool: AgentTool, args: unknown) => Promise<{ action: AgentActionView } | { error: string }>;
  applyWrite?: ApplyWrite;
}

export interface AgentLoopResult {
  answer: string;
  steps: number;
  truncated: boolean;
  timedOut: boolean;
  trace: ToolTrace[];
  pendingActionId?: string;
  usage: { tokensIn: number; tokensOut: number };
}

const FINAL_INSTRUCTION =
  'Do not call any more tools. Give your conclusion from what you already fetched, and say plainly which parts you could not determine.';

const byteLength = (text: string) => new TextEncoder().encode(text).length;

function clipBytes(text: string, max: number): string {
  if (byteLength(text) <= max) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (byteLength(text.slice(0, mid)) <= max) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo);
}

export function capToolResult(result: unknown, maxBytes = MAX_TOOL_BYTES): unknown {
  const body = JSON.stringify(result ?? null);
  const size = byteLength(body);
  // Plain JSON only: the forced final answer re-validates history, and undefined or Date fails it.
  if (size <= maxBytes) return JSON.parse(body);
  const note = `Result was ${size} bytes; only the first part is returned as raw JSON text`;
  const envelope = byteLength(JSON.stringify({ truncated: true, note, data: '' }));
  // JSON escaping can grow the clipped text, so leave room for it.
  let budget = maxBytes - envelope;
  for (;;) {
    const data = clipBytes(body, budget);
    const capped = { truncated: true, note, data };
    if (byteLength(JSON.stringify(capped)) <= maxBytes) return capped;
    budget -= 256;
  }
}

function summarize(result: unknown): string {
  if (result === null || result === undefined) return 'no result';
  if (typeof result !== 'object') return String(result).slice(0, 120);
  const record = result as Record<string, unknown>;
  if (typeof record.error === 'string') return record.error.slice(0, 200);
  const lists = Object.keys(record).filter((k) => Array.isArray(record[k])).map((k) => `${k}=${(record[k] as unknown[]).length}`);
  const head = lists.length > 0 ? lists.join(' ') : Object.keys(record).slice(0, 4).join(', ');
  return record.truncated === true ? `${head} (truncated)` : head;
}

function buildTools(
  ai: typeof import('ai'),
  options: AgentLoopOptions,
  emit: (event: AgentLoopEvent) => void,
  trace: ToolTrace[],
  proposal: { reserved: boolean; id?: string; applied: number },
): ToolSet {
  const runScoped = options.runScoped ?? ((fn) => fn());
  // The SDK runs one step's tool calls concurrently and each scoped run opens its own DB client;
  // Workers caps open connections, so queue them.
  let queue: Promise<unknown> = Promise.resolve();
  const runQueued = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(() => runScoped(fn));
    queue = next.catch(() => undefined);
    return next;
  };
  return Object.fromEntries(options.tools.map((def) => [def.name, ai.tool({
    description: def.description,
    inputSchema: def.inputSchema,
    execute: async (args: unknown) => {
      const started = Date.now();
      emit({ type: 'tool-call', toolName: def.name, input: args ?? {} });
      let output: unknown;
      let proposed: AgentActionView | undefined;
      let applied: AgentActionView | undefined;
      try {
        const autoApply = def.kind === 'write' && options.applyWrite && def.autoApply
          ? await runQueued(() => def.autoApply!(args ?? {})).catch(() => false)
          : false;
        if (autoApply) {
          if (proposal.applied >= MAX_AUTO_APPLIED) output = { error: AUTO_APPLY_LIMIT_ERROR };
          else {
            const apply = options.applyWrite!;
            proposal.applied += 1;
            const outcome = await runQueued(() => apply(def, args ?? {})).catch((error) => {
              proposal.applied -= 1;
              throw error;
            });
            if ('error' in outcome) {
              proposal.applied -= 1;
              output = { error: outcome.error };
            } else {
              applied = outcome.action;
              output = !outcome.outcome.ok
                ? { error: outcome.outcome.error }
                : outcome.action.suggested
                  ? capToolResult(outcome.outcome.result)
                  : { status: 'applied', note: APPLIED_NOTE, result: capToolResult(outcome.outcome.result) };
            }
          }
        } else if (def.kind === 'write') {
          if (!options.proposeWrite) output = { error: NO_CHANGES_ERROR };
          else if (proposal.reserved) output = { error: ONE_CHANGE_ERROR };
          else {
            const propose = options.proposeWrite;
            // Reserved before the first await: the SDK starts one step's tool calls concurrently.
            proposal.reserved = true;
            try {
              const outcome = await runQueued(() => propose(def, args ?? {}));
              if ('error' in outcome) {
                proposal.reserved = false;
                output = { error: outcome.error };
              } else {
                proposed = outcome.action;
              }
            } catch (error) {
              proposal.reserved = false;
              throw error;
            }
          }
        } else {
          output = capToolResult(await runQueued(() => def.run(args ?? {})));
        }
      } catch (error) {
        // Only access refusals are worded for the model; anything else may carry internals.
        if (error instanceof ToolAccessError) {
          output = { error: error.message };
        } else {
          options.onToolError?.(def.name, error);
          output = { error: 'Tool failed' };
        }
      }
      if (proposed) {
        proposal.id = proposed.id;
        emit({ type: 'confirm', action: proposed });
        trace.push({ toolName: def.name, ok: true, summary: 'awaiting confirmation', ms: Date.now() - started, actionId: proposed.id });
        return { status: 'awaiting_confirmation', note: AWAITING_NOTE };
      }
      const failed = Boolean(output && typeof output === 'object' && 'error' in output);
      const ms = Date.now() - started;
      if (applied) {
        emit({ type: 'applied', action: applied });
        trace.push({ toolName: def.name, ok: !failed, summary: failed ? summarize(output) : applied.suggested ? 'suggested' : 'applied', ms, actionId: applied.id });
        return output;
      }
      const summary = summarize(output);
      trace.push({ toolName: def.name, ok: !failed, summary, ms });
      if (failed) emit({ type: 'tool-error', toolName: def.name, error: summary });
      else emit({ type: 'tool-result', toolName: def.name, summary, ms });
      return output;
    },
  })]));
}

export async function runAgentLoop(options: AgentLoopOptions): Promise<AgentLoopResult> {
  const ai = await import('ai');
  const maxSteps = options.maxSteps ?? MAX_STEPS;
  const budgetMs = options.budgetMs ?? BUDGET_MS;
  const softDeadline = Date.now() + (options.softBudgetMs ?? Math.round(budgetMs * SOFT_BUDGET_SHARE));
  let softStopped = false;
  const pastSoftDeadline = () => {
    if (Date.now() >= softDeadline) softStopped = true;
    return softStopped;
  };
  // A subscriber failure must not cost the answer.
  const emit = (event: AgentLoopEvent) => {
    try {
      options.onEvent(event);
    } catch {
      // ignored on purpose
    }
  };

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, budgetMs);
  const forward = () => controller.abort();
  options.signal?.addEventListener('abort', forward);
  if (options.signal?.aborted) controller.abort();

  const messages: ModelMessage[] = options.messages.map((m) => ({ role: m.role, content: m.content }));
  const trace: ToolTrace[] = [];
  const usage = { tokensIn: 0, tokensOut: 0 };
  const proposal: { reserved: boolean; id?: string; applied: number } = { reserved: false, applied: 0 };
  const addUsage = (u: { inputTokens?: number; outputTokens?: number } | undefined) => {
    usage.tokensIn += u?.inputTokens ?? 0;
    usage.tokensOut += u?.outputTokens ?? 0;
  };
  let answer = '';
  let steps = 0;
  try {
    const result = ai.streamText({
      model: options.model,
      system: options.system,
      messages,
      tools: buildTools(ai, options, emit, trace, proposal),
      stopWhen: [ai.stepCountIs(maxSteps), () => proposal.id !== undefined, pastSoftDeadline],
      abortSignal: controller.signal,
      maxRetries: 1,
      onStepFinish: () => {
        steps += 1;
      },
    });
    for await (const part of result.fullStream) {
      if (part.type === 'start-step') {
        emit({ type: 'step-start', step: steps + 1 });
      } else if (part.type === 'text-delta') {
        answer += part.text;
        emit({ type: 'text-delta', delta: part.text });
      } else if (part.type === 'error') {
        throw part.error;
      } else if (part.type === 'abort') {
        throw new Error('aborted');
      }
    }
    const done = await result.steps;
    steps = done.length;
    addUsage(await result.totalUsage);
    if (proposal.id) {
      return { answer: answer.trim(), steps, truncated: false, timedOut: false, trace, usage, pendingActionId: proposal.id };
    }
    const exhausted = (steps >= maxSteps || softStopped) && done.at(-1)?.finishReason === 'tool-calls';
    if (!exhausted && answer.trim() !== '') {
      return { answer: answer.trim(), steps, truncated: false, timedOut: false, trace, usage };
    }

    const response = await result.response;
    const final = await ai.generateText({
      model: options.model,
      system: options.system,
      messages: [...messages, ...response.messages, { role: 'user', content: FINAL_INSTRUCTION }],
      abortSignal: controller.signal,
      maxRetries: 1,
    });
    addUsage(final.totalUsage);
    const text = final.text.trim();
    if (text) emit({ type: 'text-delta', delta: answer.trim() ? `\n\n${text}` : text });
    answer = [answer.trim(), text].filter(Boolean).join('\n\n');
    return { answer, steps, truncated: true, timedOut: softStopped, trace, usage };
  } catch (error) {
    // Out of time: the reader keeps what already streamed rather than an error.
    if (timedOut) return { answer: answer.trim(), steps, truncated: true, timedOut: true, trace, usage, ...(proposal.id ? { pendingActionId: proposal.id } : {}) };
    throw error;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', forward);
  }
}
