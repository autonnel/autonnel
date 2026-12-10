import { APICallError, RetryError } from 'ai';
import { z } from 'zod';
import type { AgentLoopEvent } from './loop';
import type { ResolvedModel } from '@/lib/ai/provider';
import type { CacheAdapter } from '@/lib/adapters/cache/types';
import { LlmNotConfiguredError } from '@/lib/llm/errors';
import { getAuditActor } from '@/lib/tenant/context';
import { createLogger } from '@/lib/logger';
import type { VisibleFunnels } from '@/lib/plugins/types';
import type { Principal } from '@/modules/shared-kernel/principal';
import { BUDGET_EXHAUSTED_CHAT } from './budget';
import { dayInTimezone } from './day';
import type { AgentLoopOptions, AgentLoopResult, AgentTool } from './loop';
import type { AgentModelSource } from './model';
import { supportsToolCalling } from './model';
import { buildSystemPrompt, type AgentMemoryContext } from './prompt';
import type { MemoryContextInput } from './memory/context';
import type { NoteScope } from './memory/notes';
import { createApplier, createProposer, type ServerRecord } from './proposals';
import { takeAgentTurn } from './rate-limit';
import type { AgentRepository } from './repository';
import type { RunScoped } from './scope';
import type { AgentPageContext, ChatTurn, StoredMessage, ToolTrace } from './types';

const logger = createLogger('AgentChat');

export const HISTORY_TURNS = 12;
export const TURN_MAX_CHARS = 8000;
export const TITLE_CHARS = 80;
const PING_MS = 10_000;
export const TOOLS_REJECTED_MESSAGE = 'This model rejected tool calls. Choose and save another model in Settings → Agent.';
export const TOOLS_UNCHECKED_MESSAGE = 'The assistant model has not passed the tool check. Choose and save a model in Settings → Agent.';
// Provider errors can carry base URLs, hostnames or keys; only the server log gets them.
export const ANSWER_FAILED_MESSAGE = 'The assistant failed to answer. Try again or choose another model in Settings → Agent.';

export const chatBodySchema = z.object({
  conversationId: z.string().min(1).max(100).optional(),
  message: z.string().trim().min(1).max(4000),
  context: z.object({
    kind: z.enum(['funnel', 'order', 'page', 'domain', 'none']),
    id: z.string().max(100).optional(),
    label: z.string().max(200).optional(),
    path: z.string().max(500),
  }),
});

export type AgentRepositoryPort = Pick<
  AgentRepository,
  | 'createConversation'
  | 'getConversation'
  | 'listConversations'
  | 'appendMessages'
  | 'deleteConversation'
  | 'recordUsage'
  | 'createAction'
  | 'recordAppliedAction'
  | 'finishAction'
  | 'supersedePending'
  | 'listActions'
>;

export interface ChatDeps {
  // A factory: on Workers the request's DB client is gone once the stream starts, so the
  // end-of-turn save builds its repository inside the scoped run.
  repository: () => AgentRepositoryPort;
  cache: Pick<CacheAdapter, 'get' | 'set'>;
  resolveModel: () => Promise<ResolvedModel & { source: AgentModelSource; name: string }>;
  runLoop: (options: AgentLoopOptions) => Promise<AgentLoopResult>;
  buildTools: (input: { principal: Principal; visible: VisibleFunnels; locals: unknown; linkOrigin?: string | null; conversationId?: string | null }) => Promise<AgentTool[]>;
  visibleFunnels: (userId: string) => Promise<VisibleFunnels>;
  siteTimezone: () => Promise<string>;
  operatorInstructions: () => Promise<string>;
  memory?: (input: MemoryContextInput) => Promise<AgentMemoryContext>;
  captureScope: () => Promise<RunScoped>;
  now: () => Date;
  tokenBudget: (input: { source: AgentModelSource; day: string }) => Promise<{ ok: boolean }>;
}

type CfLocals = { cfContext?: { waitUntil(p: Promise<unknown>): void } };

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

export function requestOrigin(request: Request): string | null {
  try {
    return new URL(request.url).origin;
  } catch {
    return null;
  }
}

export { dayInTimezone };

export const USER_MESSAGE_MARK = '[New message from the user]';

// Action outcomes are written by the server and reach the model as user turns. Adjacent user
// turns are merged here, so a message typed after a record is marked as the user's own and is
// not read as part of the record.
// A turn cut off before its answer still tells the next turn what was already looked up, so Continue does not start over.
function stoppedNote(trace: ToolTrace[] | null): string {
  const calls = (trace ?? []).map((t) => `${t.toolName} (${t.ok ? '' : 'failed: '}${t.summary.slice(0, 120)})`);
  return `[Stopped before answering. Tools already called: ${calls.join(', ')}]`;
}

export function historyTurns(messages: StoredMessage[], next?: string): ChatTurn[] {
  const parts = messages
    .filter((m) => m.content.trim() !== '' || (m.role === 'assistant' && (m.trace?.length ?? 0) > 0))
    .slice(-HISTORY_TURNS)
    .map((m) => {
      const content = m.content.slice(0, TURN_MAX_CHARS);
      if (m.role === 'assistant') return { role: 'assistant' as const, content: content || stoppedNote(m.trace), record: false };
      if (m.role === 'action') return { role: 'user' as const, content: content.replaceAll(USER_MESSAGE_MARK, '[quoted marker]'), record: true };
      return { role: 'user' as const, content, record: false };
    });
  if (next !== undefined) parts.push({ role: 'user', content: next, record: false });

  const turns: ChatTurn[] = [];
  let afterRecord = false;
  for (const part of parts) {
    const last = turns[turns.length - 1];
    if (last?.role === 'user' && part.role === 'user') {
      last.content += afterRecord && !part.record ? `\n\n${USER_MESSAGE_MARK}\n${part.content}` : `\n\n${part.content}`;
    } else {
      turns.push({ role: part.role, content: part.content });
    }
    afterRecord = part.record;
  }
  // Providers expect the conversation to open with a user turn.
  while (turns[0]?.role === 'assistant') turns.shift();
  return turns;
}

export function isToolsRejection(error: unknown): boolean {
  const candidates = [error];
  if (RetryError.isInstance(error)) candidates.push(error.lastError);
  if (error instanceof Error && error.cause) candidates.push(error.cause);
  return candidates.some((e) =>
    APICallError.isInstance(e)
    && e.statusCode === 400
    && /\btools?\b/i.test(`${e.message} ${e.responseBody ?? ''}`));
}

// Rebuilds what the reader already saw, for turns that end without a loop result (abort, error).
function partialRecorder() {
  let answer = '';
  const trace: ToolTrace[] = [];
  const started = new Map<string, number>();
  return {
    observe(event: AgentLoopEvent) {
      if (event.type === 'text-delta') answer += event.delta;
      else if (event.type === 'tool-call') started.set(event.toolName, Date.now());
      else if (event.type === 'tool-result') {
        trace.push({ toolName: event.toolName, ok: true, summary: event.summary ?? '', ms: event.ms ?? Date.now() - (started.get(event.toolName) ?? Date.now()) });
      } else if (event.type === 'confirm' || event.type === 'applied') {
        const failed = event.type === 'applied' && event.action.status === 'failed';
        const summary = event.type === 'confirm' ? 'awaiting confirmation' : failed ? event.action.error ?? 'failed' : event.action.suggested ? 'suggested' : 'applied';
        trace.push({ toolName: event.action.tool, ok: !failed, summary, ms: Date.now() - (started.get(event.action.tool) ?? Date.now()), actionId: event.action.id });
      } else if (event.type === 'tool-error') {
        trace.push({ toolName: event.toolName, ok: false, summary: event.error, ms: Date.now() - (started.get(event.toolName) ?? Date.now()) });
      }
    },
    result: () => ({ answer: answer.trim(), trace }),
  };
}

export type ResolvedAgentModel = Awaited<ReturnType<ChatDeps['resolveModel']>>;

// Model, budget and rate-limit checks shared by a new message and a Run click; nothing is written before them.
export async function admitTurn(deps: ChatDeps, principal: Principal): Promise<{ resolved: ResolvedAgentModel; now: Date } | Response> {
  let resolved: ResolvedAgentModel;
  try {
    resolved = await deps.resolveModel();
  } catch (error) {
    if (error instanceof LlmNotConfiguredError) return json({ error: error.message, code: error.code }, 412);
    logger.error('Failed to resolve agent model', { error });
    return json({ error: 'Failed to resolve the agent model' }, 500);
  }
  if (!supportsToolCalling(resolved)) {
    return json({ error: TOOLS_UNCHECKED_MESSAGE, code: 'MODEL_NO_TOOLS' }, 412);
  }

  const now = deps.now();
  const day = dayInTimezone(now, await deps.siteTimezone());
  if (!(await deps.tokenBudget({ source: resolved.source, day })).ok) {
    return json({ error: BUDGET_EXHAUSTED_CHAT, code: 'BUDGET_EXHAUSTED' }, 429);
  }
  if (!(await takeAgentTurn(deps.cache, { tenantId: principal.tenantId, userId: principal.userId }, now))) {
    return json({ error: 'Too many messages. Wait a minute and try again.' }, 429);
  }
  return { resolved, now };
}

export async function prepareTurn(input: {
  deps: ChatDeps;
  principal: Principal;
  locals: unknown;
  context: AgentPageContext;
  now: Date;
  linkOrigin?: string | null;
  conversationId?: string | null;
}): Promise<{ today: string; system: string; tools: AgentTool[] }> {
  const { deps, principal, locals, context, now } = input;
  const [siteTimezone, operatorInstructions, visible] = await Promise.all([
    deps.siteTimezone(),
    deps.operatorInstructions(),
    deps.visibleFunnels(principal.userId),
  ]);
  const memory = await deps.memory?.({ principal, visible, taskScopes: contextScopes(context) });
  const today = dayInTimezone(now, siteTimezone);
  const tools = await deps.buildTools({ principal, visible, locals, linkOrigin: input.linkOrigin ?? null, conversationId: input.conversationId ?? null });
  const watchTools = tools.some((t) => t.name === 'draft_watch');
  const system = buildSystemPrompt({ context, siteTimezone, today, operatorInstructions, watchTools, memory });
  return { today, system, tools };
}

// The funnel or page the user is looking at puts its notes first in the index.
function contextScopes(context: AgentPageContext): NoteScope[] {
  if ((context.kind === 'funnel' || context.kind === 'page') && context.id) return [{ type: context.kind, id: context.id }];
  return [];
}

type NewMessage = ServerRecord;

// Streams one loop run as NDJSON and saves the turn once it ends, even after the client left.
export function streamTurn(input: {
  request: Request;
  locals: unknown;
  principal: Principal;
  deps: ChatDeps;
  resolved: ResolvedAgentModel;
  conversationId: string;
  system: string;
  messages: ChatTurn[];
  tools: AgentTool[];
  today: string;
  runScoped: RunScoped;
  opening: unknown[];
  saveBefore: NewMessage[];
}): Response {
  const { request, locals, principal, deps, resolved, conversationId, system, messages, tools, today, runScoped } = input;

  const abort = new AbortController();
  request.signal?.addEventListener('abort', () => abort.abort());
  const encoder = new TextEncoder();
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
  let closed = false;
  const send = (event: unknown) => {
    if (closed || !streamController) return;
    try {
      streamController.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
    } catch {
      closed = true;
    }
  };

  const { ip, userAgent, requestPath } = getAuditActor();
  // Saved after the answer, so the next turn reads them after what the assistant said.
  const appliedRecords: ServerRecord[] = [];

  const run = async () => {
    for (const event of input.opening) send(event);
    const ping = setInterval(() => send({ type: 'ping' }), PING_MS);
    const partial = partialRecorder();
    let answer = '';
    let trace: ToolTrace[] = [];
    let usage = { tokensIn: 0, tokensOut: 0 };
    try {
      const result = await deps.runLoop({
        model: resolved.model,
        system,
        messages,
        tools,
        signal: abort.signal,
        runScoped,
        proposeWrite: createProposer({ repository: deps.repository, conversationId, userId: principal.userId, now: deps.now }),
        applyWrite: createApplier({
          repository: deps.repository,
          conversationId,
          userId: principal.userId,
          now: deps.now,
          requestActor: { ip, userAgent, requestPath },
          record: (message) => {
            appliedRecords.push(message);
          },
        }),
        onEvent: (event) => {
          partial.observe(event);
          send(event);
        },
        onToolError: (tool, error) => logger.error('Agent tool failed', { tool, error }),
      });
      ({ answer, trace, usage } = result);
      send({ type: 'done', explanation: result.answer, truncated: result.truncated, timedOut: result.timedOut });
    } catch (error) {
      ({ answer, trace } = partial.result());
      if (!abort.signal.aborted) {
        logger.error('Agent chat failed', { error, conversationId, modelId: resolved.modelId, toolCalls: trace.length });
        send({
          type: 'error',
          error: isToolsRejection(error) ? TOOLS_REJECTED_MESSAGE : ANSWER_FAILED_MESSAGE,
        });
      }
    } finally {
      clearInterval(ping);
      if (!closed) {
        closed = true;
        try {
          streamController?.close();
        } catch {
          // already closed
        }
      }
    }

    try {
      await runScoped(async () => {
        const toSave: NewMessage[] = [...input.saveBefore];
        if (answer || trace.length > 0) {
          toSave.push({ role: 'assistant', content: answer, trace: trace.length > 0 ? trace : null, tokensIn: usage.tokensIn, tokensOut: usage.tokensOut });
        }
        toSave.push(...appliedRecords);
        const scoped = deps.repository();
        await scoped.appendMessages(conversationId, toSave);
        await scoped.recordUsage({ day: today, source: resolved.source, tokensIn: usage.tokensIn, tokensOut: usage.tokensOut });
      });
    } catch (error) {
      logger.error('Failed to save agent turn', { error, conversationId });
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
      const task = run();
      // The turn is saved after the client may have gone; keep the Worker alive for it.
      const cf = (locals as CfLocals | undefined)?.cfContext;
      if (cf) cf.waitUntil(task);
    },
    cancel() {
      closed = true;
      abort.abort();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}

export async function handleChat(input: {
  request: Request;
  locals: unknown;
  principal: Principal;
  deps: ChatDeps;
}): Promise<Response> {
  const { request, locals, principal, deps } = input;

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }
  const parsed = chatBodySchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return json({ error: `Invalid body: ${issue?.path.join('.') || 'body'} ${issue?.message ?? ''}`.trim() }, 400);
  }
  const body = parsed.data;

  const admitted = await admitTurn(deps, principal);
  if (admitted instanceof Response) return admitted;
  const { resolved, now } = admitted;

  const repository = deps.repository();
  let conversationId: string;
  let history: StoredMessage[] = [];
  if (body.conversationId) {
    const existing = await repository.getConversation(principal.userId, body.conversationId);
    if (!existing) return json({ error: 'Conversation not found' }, 404);
    conversationId = existing.id;
    history = existing.messages;
  } else {
    const created = await repository.createConversation({
      userId: principal.userId,
      title: body.message.slice(0, TITLE_CHARS),
      context: body.context,
    });
    conversationId = created.id;
  }

  const { today, system, tools } = await prepareTurn({ deps, principal, locals, context: body.context, now, linkOrigin: requestOrigin(request), conversationId });
  const runScoped = await deps.captureScope();
  // A new message replaces any card the user has not acted on; done last so a failed setup keeps it.
  if (body.conversationId) await repository.supersedePending(conversationId);

  return streamTurn({
    request,
    locals,
    principal,
    deps,
    resolved,
    conversationId,
    system,
    messages: historyTurns(history, body.message),
    tools,
    today,
    runScoped,
    opening: [{ type: 'conversation', id: conversationId }, { type: 'start' }],
    saveBefore: [{ role: 'user', content: body.message, trace: null, tokensIn: 0, tokensOut: 0 }],
  });
}

const notFound = () => json({ error: 'Conversation not found' }, 404);
const validId = (id: string | undefined): id is string => !!id && id.length <= 100;

export async function handleListConversations(input: { userId: string; repository: AgentRepositoryPort }): Promise<Response> {
  const rows = await input.repository.listConversations(input.userId);
  return json({ conversations: rows.map(({ id, title, updatedAt }) => ({ id, title, updatedAt })) }, 200);
}

export async function handleGetConversation(input: {
  userId: string;
  id: string | undefined;
  repository: AgentRepositoryPort;
  now?: Date;
}): Promise<Response> {
  if (!validId(input.id)) return notFound();
  const conversation = await input.repository.getConversation(input.userId, input.id);
  if (!conversation) return notFound();
  // Ownership is checked above; listActions itself is not scoped to the user.
  const actions = await input.repository.listActions(conversation.id, input.now ?? new Date());
  return json({
    id: conversation.id,
    title: conversation.title,
    context: conversation.context,
    origin: conversation.origin,
    messages: conversation.messages
      .filter((m: StoredMessage) => m.role !== 'action')
      .map(({ id, role, content, trace, createdAt }: StoredMessage) => ({ id, role, content, trace, createdAt })),
    actions,
  }, 200);
}

export async function handleDeleteConversation(input: { userId: string; id: string | undefined; repository: AgentRepositoryPort }): Promise<Response> {
  if (!validId(input.id)) return notFound();
  const deleted = await input.repository.deleteConversation(input.userId, input.id);
  return deleted ? new Response(null, { status: 204 }) : notFound();
}
