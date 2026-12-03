import { McpRequestError } from '@/composition/mcp/tool-errors';
import { createLogger } from '@/lib/logger';
import { getAuditActor, runWithActor } from '@/lib/tenant/context';
import type { Principal } from '@/modules/shared-kernel/principal';
import { admitTurn, historyTurns, prepareTurn, requestOrigin, streamTurn, type AgentRepositoryPort, type ChatDeps } from './chat';
import { ToolAccessError, type ApplyOutcome } from './loop';
import { ACTION_FAILED_MESSAGE, actionMessage, outcomeText, parseArgs, SERVER_RECORD, storableResult } from './proposals';
import type { AgentRepository } from './repository';
import type { AgentActionView } from './types';

const logger = createLogger('AgentActions');

export { ACTION_FAILED_MESSAGE, SERVER_RECORD };
export const ACTION_EXPIRED_MESSAGE = 'This change expired. Ask again.';
export const ACTION_DECIDED_MESSAGE = 'This change was already run or cancelled.';
export const NO_PERMISSION_MESSAGE = 'You no longer have permission for this change.';

export type ActionRepositoryPort = AgentRepositoryPort & Pick<AgentRepository, 'getAction' | 'claimAction' | 'finishAction' | 'cancelAction'>;
export type ActionDeps = Omit<ChatDeps, 'repository'> & { repository: () => ActionRepositoryPort };

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const validId = (id: string | undefined): id is string => !!id && id.length <= 100;
const notFound = () => json({ error: 'Change not found' }, 404);

function runRecord(action: AgentActionView, outcome: ApplyOutcome): string {
  return `${SERVER_RECORD} The user clicked Run on "${action.title}" (${action.tool}). ${outcomeText(outcome)}`;
}

export async function handleRunAction(input: {
  id: string | undefined;
  request: Request;
  locals: unknown;
  principal: Principal;
  deps: ActionDeps;
}): Promise<Response> {
  const { id, request, locals, principal, deps } = input;
  if (!validId(id)) return notFound();
  const repository = deps.repository();
  const action = await repository.getAction(principal.userId, id, deps.now());
  if (!action) return notFound();
  if (action.status === 'expired') return json({ error: ACTION_EXPIRED_MESSAGE }, 410);
  if (action.status !== 'pending') return json({ error: ACTION_DECIDED_MESSAGE }, 409);

  const admitted = await admitTurn(deps, principal);
  if (admitted instanceof Response) return admitted;
  const { resolved, now } = admitted;

  const conversation = await repository.getConversation(principal.userId, action.conversationId);
  if (!conversation) return notFound();
  const context = conversation.context ?? { kind: 'none' as const, path: '/' };
  // Tools are rebuilt now, so the user's current permissions and funnel visibility decide.
  const { today, system, tools } = await prepareTurn({ deps, principal, locals, context, now, linkOrigin: requestOrigin(request), conversationId: conversation.id });
  const runScoped = await deps.captureScope();

  if (!(await repository.claimAction(principal.userId, action.id, now))) {
    return json({ error: ACTION_DECIDED_MESSAGE }, 409);
  }

  let outcome: ApplyOutcome;
  const tool = tools.find((t) => t.name === action.tool);
  if (!tool || tool.kind !== 'write') {
    outcome = { ok: false, error: NO_PERMISSION_MESSAGE };
  } else {
    try {
      parseArgs(tool.inputSchema, action.args);
      // run() parses the args again itself, so it gets them as stored.
      const { ip, userAgent, requestPath } = getAuditActor();
      const actor = { kind: 'agent' as const, userId: principal.userId, agentActionId: action.id, ip, userAgent, requestPath };
      const result = await runWithActor(actor, () => tool.run(action.args));
      outcome = { ok: true, result: storableResult(result) };
    } catch (error) {
      if (error instanceof ToolAccessError || error instanceof McpRequestError) {
        outcome = { ok: false, error: error.message };
      } else {
        logger.error('Agent action failed', { tool: action.tool, actionId: action.id, error });
        outcome = { ok: false, error: ACTION_FAILED_MESSAGE };
      }
    }
  }

  // The write already happened: a failed save must not turn it into a reported failure.
  const record = actionMessage(runRecord(action, outcome));
  try {
    await repository.finishAction(action.id, outcome.ok
      ? { status: 'done', result: outcome.result }
      : { status: 'failed', error: outcome.error });
    await repository.appendMessages(conversation.id, [record]);
  } catch (error) {
    logger.error('Agent action outcome not saved', { tool: action.tool, actionId: action.id, error });
  }

  const { conversationId: _conversationId, ...view } = action;
  const finished: AgentActionView = { ...view, status: outcome.ok ? 'done' : 'failed', error: outcome.ok ? null : outcome.error };
  const history = historyTurns([...conversation.messages, { ...record, id: 'pending', createdAt: now }]);

  return streamTurn({
    request,
    locals,
    principal,
    deps,
    resolved,
    conversationId: conversation.id,
    system,
    messages: history,
    tools,
    today,
    runScoped,
    opening: [{ type: 'action-result', action: finished }, { type: 'start' }],
    saveBefore: [],
  });
}

export async function handleCancelAction(input: {
  id: string | undefined;
  principal: Principal;
  deps: Pick<ActionDeps, 'repository' | 'now'>;
}): Promise<Response> {
  const { id, principal, deps } = input;
  if (!validId(id)) return notFound();
  const repository = deps.repository();
  const action = await repository.getAction(principal.userId, id, deps.now());
  if (!action) return notFound();
  if (action.status === 'expired') return json({ error: ACTION_EXPIRED_MESSAGE }, 410);
  if (!(await repository.cancelAction(principal.userId, action.id))) return json({ error: ACTION_DECIDED_MESSAGE }, 409);

  await repository.appendMessages(action.conversationId, [
    actionMessage(`${SERVER_RECORD} The user cancelled "${action.title}" (${action.tool}). Do not retry it unless the user asks.`),
  ]);
  const { conversationId: _conversationId, ...view } = action;
  return json({ action: { ...view, status: 'cancelled' } }, 200);
}
