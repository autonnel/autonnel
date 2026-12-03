import { describe, it, expect, vi } from 'vitest';
import { MockLanguageModelV3 } from 'ai/test';
import { z } from 'zod';
import type { AuditEntryInput } from '@/lib/audit/types';
import { LlmNotConfiguredError } from '@/lib/llm/errors';
import { getAuditActor, getCurrentPrincipal, getCurrentTenantId } from '@/lib/tenant/context';
import { runAgentLoop, type AgentLoopOptions, type AgentTool } from '../loop';
import type { AgentActionView, StoredMessage } from '../types';
import type { WatchRunView, WatchView } from '../watches/types';
import type { GoalView } from './repository';
import type { MemoryContextInput } from '../memory/context';
import {
  REVIEW_ACTION_TTL_MS,
  REVIEW_BUDGET_MS,
  REVIEW_MAX_STEPS,
  REVIEW_MIN_REMAINING_MS,
  REVIEW_RULE,
  REVIEWS_PER_TICK,
  NO_WATCHES_NOTE,
  PAUSED_CHECKS_PER_TICK,
  resumePausedGoals,
  REVIEW_SPEC_CHARS,
  runGoalReview,
  runGoalReviewSweep,
  type GoalReviewDeps,
} from './review';

const NOW = new Date('2026-12-03T10:00:00Z');
const HOUR = 3600_000;

const usage = {
  inputTokens: { total: 120, noCache: 120, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 30, text: 30, reasoning: 0 },
};

function streamOf(parts: unknown[]) {
  return {
    stream: new ReadableStream({
      start(controller) {
        for (const part of parts) controller.enqueue(part);
        controller.close();
      },
    }),
  };
}

const callStep = (toolName: string, input: unknown, id = 'c1') => streamOf([
  { type: 'stream-start', warnings: [] },
  { type: 'tool-call', toolCallId: id, toolName, input: JSON.stringify(input) },
  { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
]);

const textStep = (text: string) => streamOf([
  { type: 'stream-start', warnings: [] },
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: text },
  { type: 'text-end', id: 't' },
  { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
]);

const scripted = (...steps: ReturnType<typeof streamOf>[]) => new MockLanguageModelV3({ doStream: async () => steps.shift()! });

const goal = (over: Partial<GoalView> = {}): GoalView => ({
  id: 'g1',
  ownerId: 'u1',
  conversationId: 'c1',
  text: 'Look after my live landing pages',
  status: 'active',
  reviewDueAt: new Date(NOW.getTime() + 15 * 60_000).toISOString(),
  reviewReason: 'errors',
  lastReviewAt: null,
  lastReviewNote: null,
  reviewState: 'ok',
  createdAt: NOW.toISOString(),
  ...over,
});

const goalWatch: WatchView = {
  id: 'w1',
  ownerId: 'u1',
  name: 'LP reachable',
  sentence: 'Tell me when a live page stops answering',
  spec: {
    schedule: { cron: '*/5 * * * *', timezone: 'UTC' },
    observe: [{ id: 'p', tool: 'probe_url', args: { url: 'https://shop.example/lp' } }],
    judge: { tier: 'A', rule: { cmp: '==', left: { path: 'p.status' }, right: { num: 0 } } },
    notify: { channels: [{ type: 'me' }] },
    cooldownMinutes: 60,
  } as any,
  state: 'error',
  pausedReason: null,
  consecutiveErrors: 3,
  nextRunAt: NOW.toISOString(),
  lastRunAt: NOW.toISOString(),
  lastAlertAt: null,
  lockedUntil: null,
  linkOrigin: null,
  eventCursor: null,
  foreachState: null,
  goalId: 'g1',
  managedBy: 'agent',
  createdAt: NOW.toISOString(),
  updatedAt: NOW.toISOString(),
};

const runs: WatchRunView[] = Array.from({ length: 7 }, (_, i) => ({
  id: `r${i}`,
  watchId: 'w1',
  startedAt: new Date(NOW.getTime() - i * 5 * 60_000).toISOString(),
  ms: 10,
  outcome: 'error',
  values: null,
  observation: null,
  error: `p (probe_url): timed out ${i}`,
  notified: null,
}));

const principal = (permissions: string[] = ['AGENT', 'AGENT_WATCHES']) =>
  ({ kind: 'user', userId: 'u1', tenantId: 't1', permissions: new Set(permissions) }) as any;

function fakeAgent() {
  const actions: Array<AgentActionView & { conversationId: string; userId: string }> = [];
  const messages: Array<{ conversationId: string } & Omit<StoredMessage, 'id' | 'createdAt'>> = [];
  const conversations = new Map<string, { id: string; userId: string; history: StoredMessage[] }>([
    ['c1', { id: 'c1', userId: 'u1', history: [
      { id: 'm1', role: 'user', content: 'Look after my live landing pages', trace: null, tokensIn: 0, tokensOut: 0, createdAt: NOW },
      { id: 'm2', role: 'assistant', content: 'I will propose a goal.', trace: null, tokensIn: 0, tokensOut: 0, createdAt: NOW },
    ] }],
  ]);
  const view = (input: any, status: AgentActionView['status'], expiresAt: Date): AgentActionView & { conversationId: string; userId: string } => ({
    id: `a${actions.length + 1}`,
    tool: input.tool,
    title: input.title,
    args: input.args,
    preview: input.preview,
    destructive: input.destructive,
    status,
    error: null,
    expiresAt: expiresAt.toISOString(),
    conversationId: input.conversationId,
    userId: input.userId,
  });
  const repo = {
    actions,
    messages,
    conversations,
    getConversation: vi.fn(async (userId: string, id: string) => {
      const c = conversations.get(id);
      return c && c.userId === userId ? { id: c.id, title: 't', context: null, origin: 'chat' as const, messages: c.history } : null;
    }),
    createConversation: vi.fn(async (input: { userId: string; title: string }) => {
      const id = `c${conversations.size + 1}`;
      conversations.set(id, { id, userId: input.userId, history: [] });
      return { id };
    }),
    appendMessages: vi.fn(async (conversationId: string, list: Array<Omit<StoredMessage, 'id' | 'createdAt'>>) => {
      for (const m of list) messages.push({ conversationId, ...m });
    }),
    recordUsage: vi.fn(async () => {}),
    createAction: vi.fn(async (input: any) => {
      const row = view(input, 'pending', input.expiresAt);
      actions.push(row);
      return row;
    }),
    recordAppliedAction: vi.fn(async (input: any) => {
      const row = { ...view(input, 'running', input.now), autoApplied: true };
      actions.push(row);
      return row;
    }),
    finishAction: vi.fn(async (id: string, outcome: { status: 'done' | 'failed' }) => {
      actions.find((a) => a.id === id)!.status = outcome.status;
    }),
  };
  return repo;
}

function watchTools(state: { paused: boolean; deleted: boolean; created: number; contexts: unknown[] }): AgentTool[] {
  return [
    {
      name: 'list_watches',
      description: 'd',
      inputSchema: z.object({}),
      kind: 'read',
      run: async () => {
        state.contexts.push({ tenantId: getCurrentTenantId(), userId: getCurrentPrincipal()?.userId });
        return { watches: [{ id: 'w1' }] };
      },
    },
    {
      name: 'pause_watch',
      description: 'd',
      inputSchema: z.object({ id: z.string(), paused: z.boolean() }),
      kind: 'write',
      title: 'Pause watch',
      autoApply: async () => true,
      run: async () => {
        state.paused = true;
        return { id: 'w1', state: 'paused', actor: getAuditActor() };
      },
    },
    {
      name: 'delete_watch',
      description: 'd',
      inputSchema: z.object({ id: z.string() }),
      kind: 'write',
      title: 'Delete watch',
      destructive: true,
      autoApply: async () => false,
      run: async () => {
        state.deleted = true;
        return { deleted: true };
      },
    },
    {
      name: 'save_watch',
      description: 'd',
      inputSchema: z.object({ name: z.string() }),
      kind: 'write',
      title: 'Save watch',
      run: async () => {
        state.created++;
        return { id: 'w9' };
      },
    },
  ];
}

function setup(over: Partial<GoalReviewDeps> = {}, model: MockLanguageModelV3 = scripted(textStep('Checked the watch; nothing to change.'))) {
  const agent = fakeAgent();
  const audits: Array<{ entry: AuditEntryInput; actor: ReturnType<typeof getAuditActor> }> = [];
  const state = { paused: false, deleted: false, created: 0, contexts: [] as unknown[] };
  const loopCalls: AgentLoopOptions[] = [];
  const deps = {
    tenantId: 't1',
    goals: {
      finishReview: vi.fn(async () => null),
      setStatus: vi.fn(async () => true),
      setConversation: vi.fn(async () => true),
    },
    goalWatches: vi.fn(async () => [goalWatch]),
    recentRuns: vi.fn(async (_id: string, limit: number) => runs.slice(0, limit)),
    agent: () => agent,
    principalFor: vi.fn(async () => principal()),
    visibleFunnels: vi.fn(async () => ({ all: false as const, funnelIds: ['f1'] })),
    buildTools: vi.fn(async () => watchTools(state)),
    resolveModel: vi.fn(async () => ({ model, protocol: 'openai', source: 'tenant' as const, name: 'gpt', modelId: 'gpt' }) as any),
    tokenBudget: vi.fn(async () => ({ ok: true })),
    siteTimezone: vi.fn(async () => 'UTC'),
    operatorInstructions: vi.fn(async () => 'Always answer in English.'),
    runLoop: vi.fn(async (options: AgentLoopOptions) => {
      loopCalls.push(options);
      return runAgentLoop(options);
    }),
    recordAudit: vi.fn((entry: AuditEntryInput) => {
      audits.push({ entry, actor: getAuditActor() });
    }),
    ...over,
  } satisfies GoalReviewDeps;
  return { deps, agent, audits, state, loopCalls };
}

describe('runGoalReview', () => {
  it('uses the review limits', () => {
    expect(REVIEW_MAX_STEPS).toBe(12);
    expect(REVIEW_BUDGET_MS).toBe(60_000);
    expect(REVIEW_ACTION_TTL_MS).toBe(24 * HOUR);
    expect(REVIEWS_PER_TICK).toBe(1);
    expect(REVIEW_MIN_REMAINING_MS).toBe(60_000);
  });

  it("reads the goal owner's memory into the review prompt and the goal notes into the first message", async () => {
    const memory = vi.fn(async (_input: MemoryContextInput) => ({ store: 'STORE MEMO', personal: 'OWNER MEMO', index: 'INDEX', taskNotes: 'GOAL NOTE BODY' }));
    const { deps, loopCalls } = setup({ memory });
    await runGoalReview(goal(), deps, NOW);
    expect(memory.mock.calls[0]![0]).toMatchObject({ principal: { userId: 'u1' }, taskScopes: [{ type: 'goal', id: goal().id }, { type: 'watch', id: 'w1' }] });
    expect(loopCalls[0]!.system).toContain('STORE MEMO');
    expect(loopCalls[0]!.system).toContain('OWNER MEMO');
    expect(loopCalls[0]!.system).toContain('INDEX');
    const first = loopCalls[0]!.messages.at(-1)!;
    expect(String(first.content)).toContain('Notes for this task:\nGOAL NOTE BODY');
  });

  it('runs the loop with the review prompt, stores the note in the goal conversation, records usage and one audit entry', async () => {
    const { deps, agent, audits, loopCalls } = setup();
    const result = await runGoalReview(goal(), deps, NOW);
    expect(result).toEqual({ status: 'ok', applied: 0, proposed: 0 });

    const options = loopCalls[0]!;
    expect(options.maxSteps).toBe(12);
    expect(options.budgetMs).toBe(60_000);
    expect(options.system).toContain('You are the assistant inside the admin');
    expect(options.system).toContain('Always answer in English.');
    expect(options.system).toContain('Look after my live landing pages');
    expect(options.system).toContain('a goal watch failed 3 runs in a row');
    expect(options.system).toContain(REVIEW_RULE);
    expect(REVIEW_RULE).toBe(
      'keep changes minimal; prefer tuning to adding; propose only what the reason calls for; finish with a note of at most 3 sentences on what you checked and changed, in plain text, no headings, lists or markdown',
    );
    expect(options.system).toContain('LP reachable');
    expect(options.system).toContain('p.status == 0');
    expect(options.system).toContain('timed out 4');
    expect(options.system).not.toContain('timed out 5');
    expect(deps.recentRuns).toHaveBeenCalledWith('w1', 5);
    expect(options.messages.at(-1)!.role).toBe('user');
    expect(options.messages.at(-1)!.content).toContain('[Server record, not a user request]');
    expect(options.messages[0]).toEqual({ role: 'user', content: 'Look after my live landing pages' });

    const saved = agent.messages.filter((m) => m.conversationId === 'c1');
    expect(saved.map((m) => m.role)).toEqual(['action', 'assistant']);
    expect(saved[1]!.content).toBe('Review (errors): Checked the watch; nothing to change.');
    expect(saved[1]!.tokensIn).toBe(120);
    expect(agent.recordUsage).toHaveBeenCalledWith({ day: '2026-12-03', source: 'tenant', tokensIn: 120, tokensOut: 30 });

    expect(deps.goals.finishReview).toHaveBeenCalledWith('g1', { at: NOW, state: 'ok', note: 'Checked the watch; nothing to change.' });
    expect(audits).toHaveLength(1);
    expect(audits[0]!.entry).toMatchObject({ action: 'goal.reviewed', entityType: 'goal', entityId: 'g1', entityLabel: 'Look after my live landing pages' });
    expect(audits[0]!.entry.summary).toContain('errors');
    expect(audits[0]!.entry.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'reason', after: 'errors' }),
        expect.objectContaining({ field: 'applied', after: 0 }),
        expect.objectContaining({ field: 'proposed', after: 0 }),
      ]),
    );
    expect(audits[0]!.actor).toMatchObject({ kind: 'agent', userId: 'u1' });
  });

  it('a model that deletes a goal watch leaves a 24-hour card in the goal conversation and changes nothing (Review Focus 2)', async () => {
    const model = scripted(callStep('delete_watch', { id: 'w1' }), textStep('unused'));
    const { deps, agent, state, audits } = setup({}, model);
    const result = await runGoalReview(goal(), deps, NOW);

    expect(state.deleted).toBe(false);
    expect(agent.actions).toHaveLength(1);
    expect(agent.actions[0]).toMatchObject({ tool: 'delete_watch', status: 'pending', conversationId: 'c1', userId: 'u1' });
    expect(agent.actions[0]!.expiresAt).toBe(new Date(NOW.getTime() + 24 * HOUR).toISOString());
    expect(result).toEqual({ status: 'ok', applied: 0, proposed: 1 });
    expect(audits[0]!.entry.changes).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'proposed', after: 1 })]));
    const note = agent.messages.find((m) => m.role === 'assistant')!;
    expect(note.content.startsWith('Review (errors): ')).toBe(true);
    expect(deps.goals.finishReview).toHaveBeenCalledWith('g1', expect.objectContaining({ state: 'ok' }));
  });

  it('a model that adds a watch to the goal also only gets a card (Review Focus 2)', async () => {
    const model = scripted(callStep('save_watch', { name: 'New' }), textStep('unused'));
    const { deps, agent, state } = setup({}, model);
    await runGoalReview(goal(), deps, NOW);
    expect(state.created).toBe(0);
    expect(agent.actions.map((a) => [a.tool, a.status])).toEqual([['save_watch', 'pending']]);
  });

  it('applies what the goal policy allows and saves the record after the note', async () => {
    const model = scripted(callStep('pause_watch', { id: 'w1', paused: true }), textStep('Paused the failing watch.'));
    const { deps, agent, state, audits } = setup({}, model);
    const result = await runGoalReview(goal(), deps, NOW);
    expect(state.paused).toBe(true);
    expect(result).toEqual({ status: 'ok', applied: 1, proposed: 0 });
    expect(agent.actions[0]).toMatchObject({ tool: 'pause_watch', status: 'done', autoApplied: true, conversationId: 'c1' });
    const saved = agent.messages.map((m) => m.role);
    expect(saved).toEqual(['action', 'assistant', 'action']);
    expect(agent.messages[2]!.content).toContain('The assistant applied "Pause watch" (pause_watch) directly under the goal policy.');
    expect(audits[0]!.entry.changes).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'applied', after: 1 })]));
  });

  it('builds tools with watch tools on, for the owner, with only the owner\'s funnels, in the tenant scope (Review Focus 5)', async () => {
    const model = scripted(callStep('list_watches', {}), textStep('Fine.'));
    const { deps, state } = setup({}, model);
    await runGoalReview(goal(), deps, NOW);
    expect(deps.principalFor).toHaveBeenCalledWith('u1');
    const owner = (vi.mocked(deps.visibleFunnels).mock.calls[0] as unknown[])[0] as { userId: string };
    expect(owner.userId).toBe('u1');
    expect(deps.buildTools).toHaveBeenCalledWith(expect.objectContaining({
      principal: expect.objectContaining({ userId: 'u1' }),
      visible: { all: false, funnelIds: ['f1'] },
      conversationId: 'c1',
    }));
    expect(state.contexts).toEqual([{ tenantId: 't1', userId: 'u1' }]);
  });

  it('without a tool-capable model sets no_model and does not run the loop', async () => {
    const none = setup({ resolveModel: vi.fn(async () => { throw new LlmNotConfiguredError(); }) });
    expect(await runGoalReview(goal(), none.deps, NOW)).toEqual({ status: 'no_model' });
    expect(none.deps.runLoop).not.toHaveBeenCalled();
    expect(none.deps.goals.finishReview).toHaveBeenCalledWith('g1', { at: NOW, state: 'no_model' });

    const workersAi = setup({ resolveModel: vi.fn(async () => ({ model: {}, protocol: 'workers-ai', source: 'tenant', name: 'cf' }) as any) });
    expect(await runGoalReview(goal(), workersAi.deps, NOW)).toEqual({ status: 'no_model' });
    expect(workersAi.deps.runLoop).not.toHaveBeenCalled();
    expect(workersAi.agent.messages).toEqual([]);
    expect(workersAi.audits).toEqual([]);
  });

  it('an exhausted allowance sets budget and does not run the loop', async () => {
    const { deps, agent } = setup({ tokenBudget: vi.fn(async () => ({ ok: false })) });
    expect(await runGoalReview(goal(), deps, NOW)).toEqual({ status: 'budget' });
    expect(deps.runLoop).not.toHaveBeenCalled();
    expect(deps.tokenBudget).toHaveBeenCalledWith({ source: 'tenant', day: '2026-12-03' });
    expect(deps.goals.finishReview).toHaveBeenCalledWith('g1', { at: NOW, state: 'budget' });
    expect(agent.recordUsage).not.toHaveBeenCalled();
  });

  it('a failing loop sets error, keeps the conversation as it was and writes no audit entry', async () => {
    const { deps, agent, audits } = setup({ runLoop: vi.fn(async () => { throw new Error('provider down'); }) });
    expect(await runGoalReview(goal(), deps, NOW)).toEqual({ status: 'error' });
    expect(deps.goals.finishReview).toHaveBeenCalledWith('g1', { at: NOW, state: 'error' });
    expect(agent.messages).toEqual([]);
    expect(audits).toEqual([]);
    expect(agent.recordUsage).toHaveBeenCalledWith({ day: '2026-12-03', source: 'tenant', tokensIn: 0, tokensOut: 0 });
  });

  it('a failed save after the loop still records usage, finishes the review and writes the audit entry', async () => {
    const { deps, agent, audits } = setup();
    agent.appendMessages.mockRejectedValueOnce(new Error('conversation deleted'));
    expect(await runGoalReview(goal(), deps, NOW)).toEqual({ status: 'ok', applied: 0, proposed: 0 });
    expect(agent.recordUsage).toHaveBeenCalledWith({ day: '2026-12-03', source: 'tenant', tokensIn: 120, tokensOut: 30 });
    expect(deps.goals.finishReview).toHaveBeenCalledWith('g1', { at: NOW, state: 'ok', note: 'Checked the watch; nothing to change.' });
    expect(audits).toHaveLength(1);
  });

  it.each([
    ['principalFor', { principalFor: vi.fn(async () => { throw new Error('db'); }) }],
    ['tokenBudget', { tokenBudget: vi.fn(async () => { throw new Error('db'); }) }],
    ['buildTools', { buildTools: vi.fn(async () => { throw new Error('db'); }) }],
    ['siteTimezone', { siteTimezone: vi.fn(async () => { throw new Error('db'); }) }],
  ] as Array<[string, Partial<GoalReviewDeps>]>)('a failing %s ends the review as error, retried at the daily time', async (_name, over) => {
    const { deps } = setup(over);
    expect(await runGoalReview(goal(), deps, NOW)).toEqual({ status: 'error' });
    expect(deps.runLoop).not.toHaveBeenCalled();
    expect(deps.goals.finishReview).toHaveBeenCalledWith('g1', { at: NOW, state: 'error' });
  });

  it('a failing conversation read ends the review as error', async () => {
    const { deps, agent } = setup();
    agent.getConversation.mockRejectedValueOnce(new Error('db'));
    expect(await runGoalReview(goal(), deps, NOW)).toEqual({ status: 'error' });
    expect(deps.goals.finishReview).toHaveBeenCalledWith('g1', { at: NOW, state: 'error' });
  });

  it('an owner without Agent: Watches pauses the goal and runs nothing', async () => {
    const { deps } = setup({ principalFor: vi.fn(async () => principal(['AGENT'])) });
    expect(await runGoalReview(goal(), deps, NOW)).toEqual({ status: 'owner_paused' });
    expect(deps.goals.setStatus).toHaveBeenCalledWith('g1', 'paused');
    expect(deps.resolveModel).not.toHaveBeenCalled();
    expect(deps.runLoop).not.toHaveBeenCalled();
    const gone = setup({ principalFor: vi.fn(async () => null) });
    expect(await runGoalReview(goal(), gone.deps, NOW)).toEqual({ status: 'owner_paused' });
    expect(gone.deps.goals.setStatus).toHaveBeenCalledWith('g1', 'paused');
  });

  it('pausing for a lost permission records goal.paused with the reason', async () => {
    const { deps, audits } = setup({ principalFor: vi.fn(async () => principal(['AGENT'])) });
    await runGoalReview(goal(), deps, NOW);
    expect(audits.map((a) => a.entry)).toEqual([
      expect.objectContaining({
        action: 'goal.paused',
        entityType: 'goal',
        entityId: 'g1',
        entityLabel: 'Look after my live landing pages',
        changes: [
          { field: 'status', before: 'active', after: 'paused' },
          { field: 'reason', before: null, after: 'owner lost Agent: Watches' },
        ],
      }),
    ]);
  });

  it('a goal without watches finishes as ok with a fixed note and no model call', async () => {
    const { deps, agent, audits } = setup({ goalWatches: vi.fn(async () => []) });
    expect(await runGoalReview(goal(), deps, NOW)).toEqual({ status: 'ok', applied: 0, proposed: 0 });
    expect(deps.goals.finishReview).toHaveBeenCalledWith('g1', { at: NOW, state: 'ok', note: NO_WATCHES_NOTE });
    expect(NO_WATCHES_NOTE).toBe('This goal has no watches.');
    expect(deps.resolveModel).not.toHaveBeenCalled();
    expect(deps.tokenBudget).not.toHaveBeenCalled();
    expect(deps.runLoop).not.toHaveBeenCalled();
    expect(agent.recordUsage).not.toHaveBeenCalled();
    expect(agent.createConversation).not.toHaveBeenCalled();
    expect(audits).toEqual([]);
  });

  it('shows each goal watch\'s full spec with secrets redacted and asks to copy it for update_watch', async () => {
    const spec = {
      ...goalWatch.spec,
      forEach: { tool: 'list_live_pages', args: { funnelId: 'f7', days: 3 }, key: 'pageId' },
      notify: { channels: [{ type: 'me' }, { type: 'webhook', url: 'https://in.example.com/w', secret: 'shh' }] },
    } as any;
    const { deps, loopCalls } = setup({ goalWatches: vi.fn(async () => [{ ...goalWatch, spec }]) });
    await runGoalReview(goal(), deps, NOW);
    const system = loopCalls[0]!.system;
    expect(system).toContain('"funnelId":"f7"');
    expect(system).toContain('"cooldownMinutes":60');
    expect(system).toContain('"secret":"[redacted:1]"');
    expect(system).not.toContain('shh');
    expect(system).toContain('get_watch');
  });

  it('caps a long spec in the prompt', async () => {
    const spec = { ...goalWatch.spec, observe: [{ id: 'p', tool: 'probe_url', args: { url: `https://shop.example/${'x'.repeat(5000)}` } }] } as any;
    const { deps, loopCalls } = setup({ goalWatches: vi.fn(async () => [{ ...goalWatch, spec }]) });
    await runGoalReview(goal(), deps, NOW);
    expect(loopCalls[0]!.system).toContain('x'.repeat(100));
    expect(loopCalls[0]!.system).not.toContain('x'.repeat(REVIEW_SPEC_CHARS));
    expect(loopCalls[0]!.system).toContain('(cut; read it whole with get_watch)');
    expect(REVIEW_SPEC_CHARS).toBe(3000);
  });

  it('a resumed goal reads the resume reason', async () => {
    const { deps, loopCalls } = setup();
    await runGoalReview(goal({ reviewReason: 'resumed' }), deps, NOW);
    expect(loopCalls[0]!.system).toContain('the goal was resumed');
  });

  it('starts a new conversation for the owner when the goal conversation is gone', async () => {
    const { deps, agent } = setup();
    await runGoalReview(goal({ conversationId: 'missing' }), deps, NOW);
    expect(agent.createConversation).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1' }));
    expect(deps.goals.setConversation).toHaveBeenCalledWith('g1', 'c2');
    expect(agent.messages.every((m) => m.conversationId === 'c2')).toBe(true);
  });

  it('a daily review without a reason reads as the daily check', async () => {
    const { deps, agent, loopCalls } = setup();
    await runGoalReview(goal({ reviewReason: null }), deps, NOW);
    expect(loopCalls[0]!.system).toContain('the daily check');
    expect(agent.messages.find((m) => m.role === 'assistant')!.content.startsWith('Review (daily): ')).toBe(true);
  });

  it('clips the stored note at a word boundary and keeps the full answer in the conversation', async () => {
    const long = Array.from({ length: 300 }, (_, i) => `word${i}`).join(' ');
    const { deps, agent } = setup({}, scripted(textStep(long)));
    await runGoalReview(goal(), deps, NOW);
    const patch = (vi.mocked(deps.goals.finishReview).mock.calls[0] as unknown[])[1] as { note: string };
    expect(patch.note.length).toBeLessThanOrEqual(1000);
    expect(patch.note.endsWith('…')).toBe(true);
    expect(patch.note.slice(0, -1).split(' ').every((w) => /^word\d+$/.test(w))).toBe(true);
    expect(agent.messages.find((m) => m.role === 'assistant')!.content).toBe(`Review (errors): ${long}`);
  });

  it('stores the note as plain text without markdown', async () => {
    const { deps } = setup({}, scripted(textStep('## Result\n\n- **Watches:** both `ok`.\n- Nothing *changed*.')));
    await runGoalReview(goal(), deps, NOW);
    const patch = (vi.mocked(deps.goals.finishReview).mock.calls[0] as unknown[])[1] as { note: string };
    expect(patch.note).toBe('Result Watches: both ok. Nothing changed.');
  });

  it('asks for a short plain-text note', async () => {
    const { deps, loopCalls } = setup();
    await runGoalReview(goal(), deps, NOW);
    expect(loopCalls[0]!.system).toContain('plain text, no headings, lists or markdown');
  });
});

describe('resumePausedGoals', () => {
  function resumeDeps(owners: Record<string, string[] | null>, resumed: GoalView | 'limit' | null = goal()) {
    const audits: AuditEntryInput[] = [];
    return {
      audits,
      deps: {
        paused: vi.fn(async () => [goal({ id: 'g1', ownerId: 'u1', status: 'paused' }), goal({ id: 'g2', ownerId: 'u2', status: 'paused', text: 'Bob goal' })]),
        principalFor: vi.fn(async (userId: string) => (owners[userId] ? ({ ...principal(owners[userId]!), userId }) : null)),
        resume: vi.fn(async () => resumed),
        deferAccessCheck: vi.fn(async () => true),
        recordAudit: vi.fn((entry: AuditEntryInput) => {
          audits.push(entry);
        }),
      },
    };
  }

  it('resumes goals whose owner has Agent: Watches again and checks the others an hour later', async () => {
    const { deps, audits } = resumeDeps({ u1: ['AGENT', 'AGENT_WATCHES'], u2: ['AGENT'] });
    expect(await resumePausedGoals(deps, NOW)).toEqual({ resumed: 1 });
    expect(deps.paused).toHaveBeenCalledWith(NOW, 50);
    expect(PAUSED_CHECKS_PER_TICK).toBe(50);
    expect(deps.resume).toHaveBeenCalledWith('g1', NOW);
    expect(deps.deferAccessCheck).toHaveBeenCalledWith('g2', new Date(NOW.getTime() + HOUR));
    expect(audits).toEqual([
      expect.objectContaining({ action: 'goal.resumed', entityType: 'goal', entityId: 'g1', changes: [{ field: 'status', before: 'paused', after: 'active' }] }),
    ]);
  });

  it('checks each owner once, and a full goal limit defers the resume', async () => {
    const { deps, audits } = resumeDeps({ u1: ['AGENT_WATCHES'], u2: ['AGENT_WATCHES'] }, 'limit');
    deps.paused.mockResolvedValueOnce([goal({ id: 'g1', status: 'paused' }), goal({ id: 'g3', status: 'paused' })]);
    expect(await resumePausedGoals(deps, NOW)).toEqual({ resumed: 0 });
    expect(deps.principalFor).toHaveBeenCalledTimes(1);
    expect(deps.deferAccessCheck).toHaveBeenCalledTimes(2);
    expect(audits).toEqual([]);
  });
});

describe('runGoalReviewSweep', () => {
  const clockAt = (ms: number) => () => ms;

  it('resumes paused goals before claiming, and a failing resume does not stop the review', async () => {
    const order: string[] = [];
    const resumePaused = vi.fn(async () => {
      order.push('resume');
      throw new Error('db');
    });
    const claimDueReview = vi.fn(async () => {
      order.push('claim');
      return null;
    });
    await runGoalReviewSweep({ claimDueReview, review: vi.fn(), clock: clockAt(NOW.getTime()), resumePaused }, {});
    expect(order).toEqual(['resume', 'claim']);
    expect(resumePaused).toHaveBeenCalledWith(NOW);
  });

  it('runs at most one review per tick', async () => {
    const due = [goal({ id: 'g1' }), goal({ id: 'g2' })];
    const review = vi.fn(async () => {});
    const claimDueReview = vi.fn(async () => due.shift() ?? null);
    const result = await runGoalReviewSweep({ claimDueReview, review, clock: clockAt(NOW.getTime()) }, {});
    expect(result).toEqual({ reviewed: 1 });
    expect(review).toHaveBeenCalledTimes(1);
    expect(claimDueReview).toHaveBeenCalledTimes(1);
  });

  it('claims nothing when less than 60 s of the deadline is left', async () => {
    const claimDueReview = vi.fn(async () => goal());
    const review = vi.fn(async () => {});
    const t = NOW.getTime();
    expect(await runGoalReviewSweep({ claimDueReview, review, clock: clockAt(t) }, { deadline: t + 59_999 })).toEqual({ reviewed: 0 });
    expect(claimDueReview).not.toHaveBeenCalled();
    expect(await runGoalReviewSweep({ claimDueReview, review, clock: clockAt(t) }, { deadline: t + 60_000 })).toEqual({ reviewed: 1 });
  });

  it('two ticks never run the same review: the claim hands it out once', async () => {
    let claimed = false;
    const claimDueReview = vi.fn(async () => {
      if (claimed) return null;
      claimed = true;
      return goal();
    });
    const review = vi.fn(async () => {});
    const deps = { claimDueReview, review, clock: clockAt(NOW.getTime()) };
    const [a, b] = await Promise.all([runGoalReviewSweep(deps, {}), runGoalReviewSweep(deps, {})]);
    expect(a.reviewed + b.reviewed).toBe(1);
    expect(review).toHaveBeenCalledTimes(1);
  });

  it('a failing review does not fail the sweep', async () => {
    const result = await runGoalReviewSweep(
      { claimDueReview: async () => goal(), review: async () => { throw new Error('boom'); }, clock: clockAt(NOW.getTime()) },
      {},
    );
    expect(result).toEqual({ reviewed: 0 });
  });
});
