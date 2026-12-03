import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PermissionSet } from '@/modules/shared-kernel/permission-set';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';
import type { Principal } from '@/modules/shared-kernel/principal';
import { ToolAccessError, type AgentTool } from '../loop';
import type { WatchView } from './types';
import { MAX_WATCHES, NO_MY_CHANNEL, NO_RECENT_CHANGE, watchAgentTools, type WatchToolsContext, type WatchUser } from './tools';
import { clearBacktestCache, NO_AI_BACKTEST_NOTE, NO_FOREACH_BACKTEST_NOTE } from './backtest';
import { NO_MODEL_ERROR, type LlmJudgeResult, type WatchLlm } from './llm-judge';
import { BUDGET_EXHAUSTED_RUN } from '../budget';
import { GoalLimitError, type GoalView } from '../goals/repository';
import { createApplier, POLICY_CHANGED_ERROR } from '../proposals';

const NOW = new Date('2026-12-02T10:00:00Z');

const principal = (features: string[], userId = 'u2'): Principal => ({
  kind: 'user',
  userId,
  tenantId: 't1',
  permissions: PermissionSet.of(features.map(toFeatureKey)),
});

const readTool = (name: string, run: (args: any) => unknown = () => ({ total: { paid: 9, lp1: 500 } })): AgentTool => ({
  name,
  description: '',
  inputSchema: {} as any,
  kind: 'read',
  run: vi.fn(async (args: unknown) => run(args)),
});

const spec = (over: Record<string, unknown> = {}) => ({
  schedule: { cron: '0 9 * * *', timezone: 'UTC' },
  observe: [{ id: 'm', tool: 'query_metric', args: { startDate: '$today-1', endDate: '$today-1' } }],
  judge: {
    tier: 'A',
    rule: { cmp: '<', left: { path: 'm.total.paid' }, right: { num: 5 } },
    minSample: { path: 'm.total.lp1', min: 100 },
  },
  notify: { channels: [{ type: 'me' }] },
  ...over,
});

const watchView = (over: Partial<WatchView> = {}): WatchView => ({
  id: 'w1',
  ownerId: 'u1',
  name: 'Paid drop',
  sentence: 'Tell me when paid orders drop below 5',
  spec: spec() as any,
  state: 'ok',
  pausedReason: null,
  consecutiveErrors: 0,
  nextRunAt: NOW.toISOString(),
  lastRunAt: null,
  lastAlertAt: null,
  lockedUntil: null,
  linkOrigin: 'https://old.example',
  eventCursor: null,
  foreachState: null,
  goalId: null,
  managedBy: null,
  createdAt: NOW.toISOString(),
  updatedAt: NOW.toISOString(),
  ...over,
});

function fakeRepo(watches: WatchView[] = [], count?: number) {
  return {
    count: vi.fn(async () => count ?? watches.length),
    create: vi.fn(async (input: any) => watchView({ ...input, id: 'w_new', nextRunAt: input.nextRunAt.toISOString() })),
    get: vi.fn(async (id: string) => watches.find((w) => w.id === id) ?? null),
    list: vi.fn(async () => watches),
    update: vi.fn(async (id: string, patch: any) => {
      const w = watches.find((x) => x.id === id);
      return w ? { ...w, ...patch, nextRunAt: (patch.nextRunAt ?? new Date(w.nextRunAt)).toISOString() } : null;
    }),
    remove: vi.fn(async (id: string) => watches.some((w) => w.id === id)),
    listRuns: vi.fn(async () => []),
  };
}

const goalView = (over: Partial<GoalView> = {}): GoalView => ({
  id: 'g1',
  ownerId: 'u2',
  conversationId: 'c9',
  text: 'Look after my live pages',
  status: 'active',
  reviewDueAt: NOW.toISOString(),
  reviewReason: 'daily',
  lastReviewAt: null,
  lastReviewNote: null,
  reviewState: 'ok',
  createdAt: NOW.toISOString(),
  ...over,
});

function fakeGoals(goals: GoalView[] = [], fail?: Error) {
  return {
    create: vi.fn(async (input: any, watches: any[]) => {
      if (fail) throw fail;
      const goal = goalView({ id: 'g_new', ownerId: input.ownerId, conversationId: input.conversationId, text: input.text });
      return { goal, watches: watches.map((w, i) => watchView({ ...w, id: `w_g${i}`, goalId: goal.id, managedBy: 'agent', ownerId: input.ownerId, nextRunAt: w.nextRunAt.toISOString() })) };
    }),
    get: vi.fn(async (id: string) => goals.find((g) => g.id === id) ?? null),
    list: vi.fn(async (filter: { ownerId?: string }) => goals.filter((g) => !filter.ownerId || g.ownerId === filter.ownerId)),
  };
}

function setup(opts: { history?: WatchToolsContext['auditHistory']; siteTimezone?: string; features?: string[]; readTools?: AgentTool[]; repo?: ReturnType<typeof fakeRepo>; allFunnels?: boolean; budget?: { watchLimit: number; minWatchIntervalMinutes: number }; llm?: WatchLlm; goals?: ReturnType<typeof fakeGoals>; conversationId?: string | null; noPersonalChannel?: boolean } = {}) {
  const repo = opts.repo ?? fakeRepo();
  const goals = opts.goals ?? fakeGoals();
  const ctx: WatchToolsContext = {
    principal: principal(opts.features ?? ['AGENT_WATCHES']),
    visible: opts.allFunnels === false ? { all: false, funnelIds: ['f1'] } : { all: true },
    readTools: opts.readTools ?? [readTool('query_metric')],
    repository: () => repo as any,
    linkOrigin: 'https://admin.example',
    now: () => NOW,
    users: async (ids) => ids.flatMap((id): WatchUser[] => (id === 'u1' ? [{ id, name: 'Alice', email: 'alice@example.com' }] : id === 'u2' ? [{ id, name: null, email: 'bob@example.com' }] : [])),
    pairings: async () => [{ id: 'p1', name: 'Ops', enabled: true, channel: { type: 'slack', webhookUrl: 'https://hooks.slack.com/x' } } as any],
    personalChannel: async () => (opts.noPersonalChannel ? null : { type: 'email', address: 'me@example.com' }),
    siteTimezone: async () => opts.siteTimezone ?? 'Asia/Shanghai',
    latestAuditSeq: async () => 41n,
    auditHistory: opts.history ?? (async () => []),
    goals: () => goals as any,
    conversationId: () => (opts.conversationId === undefined ? 'c1' : opts.conversationId),
    ...(opts.budget ? { budget: async () => opts.budget! } : {}),
    ...(opts.llm ? { llm: opts.llm } : {}),
  };
  const tools = Object.fromEntries(watchAgentTools(ctx).map((t) => [t.name, t]));
  return { tools, repo, goals };
}

const input = (over: Record<string, unknown> = {}) => ({
  name: 'Paid drop',
  sentence: 'Tell me when paid orders drop below 5',
  spec: spec(),
  ...over,
});

beforeEach(() => clearBacktestCache());
afterEach(() => vi.useRealTimers());

describe('watchAgentTools', () => {
  it('declares kinds, titles and destructiveness', () => {
    const { tools } = setup();
    expect(Object.keys(tools).sort()).toEqual(
      ['create_goal', 'delete_watch', 'draft_watch', 'get_watch', 'list_goals', 'list_watch_runs', 'list_watches', 'pause_watch', 'save_watch', 'update_watch'].sort(),
    );
    expect(tools.draft_watch.kind).toBe('read');
    expect(tools.list_watches.kind).toBe('read');
    expect(tools.list_watch_runs.kind).toBe('read');
    expect(tools.get_watch).toMatchObject({ kind: 'read', title: 'Get watch' });
    expect(tools.save_watch).toMatchObject({ kind: 'write', title: 'Save watch' });
    expect(tools.update_watch).toMatchObject({ kind: 'write', title: 'Update watch' });
    expect(tools.pause_watch).toMatchObject({ kind: 'write', title: 'Pause watch' });
    expect(tools.save_watch.destructive).toBeFalsy();
  });

  it('save_watch preview reuses the draft backtest', async () => {
    const metric = readTool('query_metric');
    const { tools } = setup({ readTools: [metric] });
    await tools.draft_watch.run(input());
    const calls = (metric.run as any).mock.calls.length;
    expect(calls).toBe(31);
    await tools.save_watch.preview!(input());
    expect((metric.run as any).mock.calls.length).toBe(calls);
  });

  it('save_watch preview backtest stops at 15 s on a cache miss', async () => {
    vi.useFakeTimers({ now: NOW });
    const metric = readTool('query_metric', () => new Promise(() => {}));
    const { tools } = setup({ readTools: [metric] });
    const pending = tools.save_watch.preview!(input());
    await vi.advanceTimersByTimeAsync(15_001);
    const preview = await pending;
    const row = preview.changes.find((c) => c.field === 'Backtest');
    expect(row?.after).toContain('15 s limit');
  });

  it('draft_watch caps each dry-run step at 20 s', async () => {
    vi.useFakeTimers({ now: NOW });
    const metric = readTool('query_metric', () => new Promise(() => {}));
    const { tools } = setup({ readTools: [metric] });
    const pending = tools.draft_watch.run(input());
    await vi.advanceTimersByTimeAsync(20_001);
    await vi.advanceTimersByTimeAsync(30_001);
    const out = (await pending) as any;
    expect(out.current.outcome).toBe('error');
    expect(out.current.error).toContain('timed out');
    expect(out.backtest.partial).toBe(true);
  });

  it('draft_watch documents the literal channel shapes', () => {
    const { tools } = setup();
    const text = tools.draft_watch.description;
    expect(text).toContain("{ type: 'email', recipients: [...] }");
    expect(text).toContain("{ type: 'slack', webhookUrl }");
    expect(text).toContain("{ type: 'webhook', url, secret? }");
    expect(text).toContain('Settings: Notifications');
  });

  it('pause and delete previews name the owner', async () => {
    const repo = fakeRepo([watchView()]);
    const { tools } = setup({ repo });
    const pause = await tools.pause_watch.preview!({ id: 'w1', paused: true });
    expect(pause.changes.find((c) => c.field === 'Owner')?.after).toBe('Alice');
    const del = await tools.delete_watch.preview!({ id: 'w1' });
    expect(del.changes.find((c) => c.field === 'Owner')?.before).toBe('Alice');
    const list = (await tools.list_watches.run({})) as any;
    expect(list.watches[0].owner).toBe('Alice');
  });

  it('update_watch with a new spec resets state and errors', async () => {
    const repo = fakeRepo([watchView({ state: 'error', consecutiveErrors: 4 })]);
    const { tools } = setup({ repo });
    await tools.update_watch.run({ id: 'w1', spec: spec({ cooldownMinutes: 30 }) });
    const patch = repo.update.mock.calls[0][1];
    expect(patch).toMatchObject({ state: 'ok', consecutiveErrors: 0 });
    expect(patch.nextRunAt.toISOString()).toBe('2026-12-03T09:00:00.000Z');
  });

  it('delete_watch is destructive', () => {
    const { tools } = setup();
    expect(tools.delete_watch).toMatchObject({ kind: 'write', title: 'Delete watch', destructive: true });
  });

  it('draft_watch rejects a tool the user lacks', async () => {
    const { tools } = setup({ readTools: [readTool('list_orders')] });
    const out = (await tools.draft_watch.run(input())) as any;
    expect(out.valid).toBe(false);
    expect(out.errors.join(' ')).toContain('query_metric');
  });

  it('refuses to send to me until the user has set a notification method', async () => {
    const { tools, repo } = setup({ noPersonalChannel: true });
    const out = (await tools.draft_watch.run(input())) as any;
    expect(out.valid).toBe(false);
    expect(out.errors).toContain(NO_MY_CHANNEL);
    await expect(tools.save_watch.run(input())).rejects.toThrow('/account/notifications');
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('draft_watch returns next three runs', async () => {
    const { tools } = setup();
    const out = (await tools.draft_watch.run(input())) as any;
    expect(out.valid).toBe(true);
    expect(out.reading).toBe('m.total.paid < 5');
    expect(out.schedule).toMatchObject({ cron: '0 9 * * *', timezone: 'UTC' });
    expect(out.schedule.nextRuns).toEqual(['2026-12-03 09:00', '2026-12-04 09:00', '2026-12-05 09:00']);
    expect(out.channels).toEqual(['Me (Email)']);
    expect(out.current).toMatchObject({ result: false });
    expect(out.backtest).toMatchObject({ supported: true, evaluations: 30, alerts: [] });
  });

  it('draft_watch reports spec errors', async () => {
    const { tools } = setup();
    const out = (await tools.draft_watch.run(input({ spec: spec({ judge: { tier: 'A', rule: { cmp: '<', left: { path: 'm.total.paid' }, right: { num: 5 } } } }) }))) as any;
    expect(out.valid).toBe(false);
    expect(out.errors.join(' ')).toContain('minSample');
  });

  it('save_watch preview lists backtest alert dates', async () => {
    const low = new Set(['2026-11-04', '2026-11-10', '2026-11-20']);
    const metric = readTool('query_metric', (args) => ({ total: { paid: low.has(args.startDate) ? 1 : 9, lp1: 500 } }));
    const { tools } = setup({ readTools: [metric] });
    const preview = await tools.save_watch.preview!(input());
    const rows = Object.fromEntries(preview.changes.map((c) => [c.field, c.after]));
    expect(rows.Name).toBe('Paid drop');
    expect(rows.Rule).toBe('m.total.paid < 5');
    expect(rows.Channels).toBe('Me (Email)');
    expect(rows.Schedule).toContain('0 9 * * *');
    expect(rows.Backtest).toBe(
      'would have alerted 3 times in 30 runs (0 skipped: sample too small or missing data; 0 errors): 2026-11-05, 2026-11-11, 2026-11-21',
    );
    expect(preview.note).toBeUndefined();
  });

  it('save_watch preview notes errors when invalid', async () => {
    const { tools } = setup({ readTools: [] });
    const preview = await tools.save_watch.preview!(input());
    expect(preview.note).toContain('query_metric');
  });

  it('save_watch creates the watch with owner, next run and link origin', async () => {
    const { tools, repo } = setup();
    await tools.save_watch.run(input());
    expect(repo.create).toHaveBeenCalledTimes(1);
    const arg = repo.create.mock.calls[0][0];
    expect(arg).toMatchObject({ ownerId: 'u2', name: 'Paid drop', linkOrigin: 'https://admin.example' });
    expect(arg.nextRunAt.toISOString()).toBe('2026-12-03T09:00:00.000Z');
    expect(arg.spec.cooldownMinutes).toBe(60);
  });

  it('save_watch refuses a slack channel without settings.notifications', async () => {
    const slack = spec({ notify: { channels: [{ type: 'slack', webhookUrl: 'https://hooks.slack.com/x' }] } });
    const { tools, repo } = setup();
    await expect(tools.save_watch.run(input({ spec: slack }))).rejects.toThrow(ToolAccessError);
    await expect(tools.save_watch.run(input({ spec: slack }))).rejects.toThrow(/notifications/i);
    expect(repo.create).not.toHaveBeenCalled();

    const allowed = setup({ features: ['AGENT_WATCHES', 'SETTINGS_NOTIFICATIONS'] });
    await allowed.tools.save_watch.run(input({ spec: slack }));
    expect(allowed.repo.create).toHaveBeenCalledTimes(1);
  });

  it('save_watch accepts an existing pairing and refuses an unknown one', async () => {
    const { tools, repo } = setup();
    await tools.save_watch.run(input({ spec: spec({ notify: { channels: [{ type: 'pairing', pairingId: 'p1' }] } }) }));
    expect(repo.create).toHaveBeenCalledTimes(1);
    await expect(
      tools.save_watch.run(input({ spec: spec({ notify: { channels: [{ type: 'pairing', pairingId: 'nope' }] } }) })),
    ).rejects.toThrow(/pairing/i);
  });

  it('save_watch refuses the 51st watch', async () => {
    const { tools, repo } = setup({ repo: fakeRepo([], MAX_WATCHES) });
    expect(MAX_WATCHES).toBe(50);
    await expect(tools.save_watch.run(input())).rejects.toThrow(/50/);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('save_watch uses the budget watch limit', async () => {
    const { tools, repo } = setup({ repo: fakeRepo([], 3), budget: { watchLimit: 3, minWatchIntervalMinutes: 5 } });
    await expect(tools.save_watch.run(input())).rejects.toThrow(/already has 3 watches/);
    expect(repo.create).not.toHaveBeenCalled();
    const under = setup({ repo: fakeRepo([], 2), budget: { watchLimit: 3, minWatchIntervalMinutes: 5 } });
    await expect(under.tools.save_watch.run(input())).resolves.toMatchObject({ id: 'w_new' });
  });

  it('list_watches returns the effective limit', async () => {
    expect(await setup().tools.list_watches.run({})).toMatchObject({ max: MAX_WATCHES });
    expect(await setup({ budget: { watchLimit: 7, minWatchIntervalMinutes: 5 } }).tools.list_watches.run({})).toMatchObject({ max: 7 });
  });

  it('draft_watch applies the budget minimum interval', async () => {
    const budget = { watchLimit: 50, minWatchIntervalMinutes: 60 };
    const fast = spec({ schedule: { cron: '*/30 * * * *', timezone: 'UTC' } });
    const result = await setup({ budget }).tools.draft_watch.run({ name: 'n', sentence: 's', spec: fast }) as any;
    expect(result.valid).toBe(false);
    expect(result.errors.join(' ')).toMatch(/1 hour/);
    await expect(setup({ budget }).tools.save_watch.run(input({ spec: fast }))).rejects.toThrow(/1 hour/);
  });

  it('update_watch transfers ownership', async () => {
    const repo = fakeRepo([watchView()]);
    const { tools } = setup({ repo });
    const preview = await tools.update_watch.preview!({ id: 'w1', name: 'Paid drop 2' });
    const name = preview.changes.find((c) => c.field === 'Name');
    expect(name).toMatchObject({ before: 'Paid drop', after: 'Paid drop 2' });
    expect(preview.changes.find((c) => c.field === 'Owner')).toMatchObject({ before: 'Alice', after: 'bob@example.com (you)' });
    await tools.update_watch.run({ id: 'w1', name: 'Paid drop 2' });
    const [id, patch] = repo.update.mock.calls[0];
    expect(id).toBe('w1');
    expect(patch).toMatchObject({ ownerId: 'u2', name: 'Paid drop 2', linkOrigin: 'https://admin.example' });
  });

  it('update_watch revalidates the kept spec against the caller tools', async () => {
    const repo = fakeRepo([watchView()]);
    const { tools } = setup({ repo, readTools: [] });
    await expect(tools.update_watch.run({ id: 'w1', name: 'x' })).rejects.toThrow(/query_metric/);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('pause_watch resumes with a fresh schedule', async () => {
    const repo = fakeRepo([watchView({ state: 'paused', pausedReason: 'x', consecutiveErrors: 3 })]);
    const { tools } = setup({ repo });
    await tools.pause_watch.run({ id: 'w1', paused: false });
    const patch = repo.update.mock.calls[0][1];
    expect(patch).toMatchObject({ state: 'ok', consecutiveErrors: 0, pausedReason: null });
    expect(patch.nextRunAt.toISOString()).toBe('2026-12-03T09:00:00.000Z');
  });

  it('delete_watch removes and reports unknown ids', async () => {
    const repo = fakeRepo([watchView()]);
    const { tools } = setup({ repo });
    await tools.delete_watch.run({ id: 'w1' });
    expect(repo.remove).toHaveBeenCalledWith('w1');
    await expect(tools.delete_watch.run({ id: 'zzz' })).rejects.toThrow(ToolAccessError);
  });

  it('list_watch_runs caps the limit at 50', async () => {
    const repo = fakeRepo([watchView()]);
    const { tools } = setup({ repo });
    await expect(tools.list_watch_runs.run({ id: 'w1', limit: 51 })).rejects.toThrow();
    await tools.list_watch_runs.run({ id: 'w1', limit: 50 });
    expect(repo.listRuns).toHaveBeenCalledWith('w1', 50);
  });

  it('list_watch_runs hides run data from a caller who cannot read the observed tools', async () => {
    const rows = [
      { id: 'r1', watchId: 'w1', startedAt: NOW.toISOString(), ms: 1, outcome: 'alert', values: { 'm.total.paid': 3 }, observation: { m: 1 }, error: null,
        notified: [{ channel: 'Slack', status: 'failed', error: 'POST https://hooks.slack.com/services/T/B/x failed' }] },
      { id: 'r2', watchId: 'w1', startedAt: NOW.toISOString(), ms: 1, outcome: 'error', values: null, observation: null, error: 'connect postgres://u:p@db.internal:5432/x refused', notified: null },
    ];
    const read = async (features: string[], allFunnels = true) => {
      const repo = fakeRepo([watchView()]);
      repo.listRuns.mockResolvedValueOnce(rows as any);
      const { tools } = setup({ repo, features, allFunnels });
      return ((await tools.list_watch_runs.run({ id: 'w1' })) as any).runs;
    };
    const hidden = [
      { id: 'r1', watchId: 'w1', startedAt: NOW.toISOString(), ms: 1, outcome: 'alert', values: null, error: null, notified: [{ channel: 'Slack', status: 'failed' }] },
      { id: 'r2', watchId: 'w1', startedAt: NOW.toISOString(), ms: 1, outcome: 'error', values: null, error: 'The run failed.', notified: null },
    ];
    expect(await read(['AGENT_WATCHES'])).toEqual(hidden);
    expect(await read(['AGENT_WATCHES', 'ANALYTICS'], false)).toEqual(hidden);
    const shown = await read(['AGENT_WATCHES', 'ANALYTICS']);
    expect(shown[0].values).toEqual({ 'm.total.paid': 3 });
    expect(shown[0].notified[0].error).toBe('POST hooks.slack.com failed');
    expect(shown[1].error).toBe('connect db.internal:5432 refused');
    expect(shown[0]).not.toHaveProperty('observation');
  });

  it('backtest card reports skipped and errored runs and caps the dates', async () => {
    let n = 0;
    const metric = readTool('query_metric', () => {
      n += 1;
      if (n === 2) throw new Error('boom');
      return { total: { paid: 1, lp1: n >= 3 && n <= 7 ? 10 : 500 } };
    });
    const { tools } = setup({ readTools: [metric] });
    const out = (await tools.draft_watch.run(input())) as any;
    const text = out.backtest.summary as string;
    expect(text).toMatch(/^would have alerted 24 times in 30 runs \(5 skipped: sample too small or missing data; 1 error\): /);
    expect(text.split(': ').at(-1)!.split(', ')).toHaveLength(11);
    expect(text).toContain(', and 14 more');
    const preview = await tools.save_watch.preview!(input());
    expect(preview.changes.find((c) => c.field === 'Backtest')?.after).toMatch(/^would have alerted 30 times in 30 runs .*, and 20 more$/);
  });

  it('backtest card says when no run had usable history', async () => {
    const metric = readTool('query_metric', () => ({ total: { paid: 1, lp1: 10 } }));
    const { tools } = setup({ readTools: [metric] });
    const out = (await tools.draft_watch.run(input())) as any;
    expect(out.backtest.summary).toBe('No usable history: every run was skipped or failed.');
  });

  it('a $today metric watch carries the partial data note', async () => {
    const today = spec({ observe: [{ id: 'm', tool: 'query_metric', args: { startDate: '$today', endDate: '$today' } }] });
    const { tools } = setup();
    const out = (await tools.draft_watch.run(input({ spec: today }))) as any;
    expect(out.backtest.summary).toContain("Uses today's partial data; the backtest checks only the first run of each day.");
    const preview = await tools.save_watch.preview!(input({ spec: today }));
    expect(preview.changes.find((c) => c.field === 'Backtest')?.after).toContain("Uses today's partial data");
    const yesterday = (await tools.draft_watch.run(input())) as any;
    expect(yesterday.backtest.summary).not.toContain('partial data');
  });

  describe('tier B and C', () => {
    const fakeLlm = (result: LlmJudgeResult = { kind: 'verdict', alert: true, reason: 'Paid fell to 1.' }) => ({
      judge: vi.fn(async () => result),
      explain: vi.fn(async () => null),
    });
    const bSpec = (over: Record<string, unknown> = {}) =>
      spec({
        schedule: { cron: '0 9 * * *', timezone: 'UTC' },
        judge: { tier: 'B', question: 'Are paid orders unusually low?', observeIds: ['m'], minSample: { path: 'm.total.lp1', min: 100 } },
        ...over,
      });
    const cSpec = (over: Record<string, unknown> = {}) =>
      spec({ schedule: { cron: '0 */6 * * *', timezone: 'UTC' }, observe: [], judge: { tier: 'C', task: 'Check that checkout works.' }, ...over });

    it('draft of a B spec returns the dry-run verdict and no backtest', async () => {
      const metric = readTool('query_metric', () => ({ total: { paid: 1, lp1: 500 } }));
      const llm = fakeLlm();
      const { tools } = setup({ readTools: [metric], llm });
      const out = (await tools.draft_watch.run(input({ spec: bSpec() }))) as any;
      expect(out.valid).toBe(true);
      expect(out.tier).toBe('B');
      expect(out.reading).toBe('Asks: Are paid orders unusually low?');
      expect(out.backtest).toBeNull();
      expect(out.backtestNote).toBe(NO_AI_BACKTEST_NOTE);
      expect(out.current).toEqual({ result: true, outcome: 'alert', values: { verdict: true, reason: 'Paid fell to 1.' } });
      expect(llm.judge).toHaveBeenCalledTimes(1);
      expect(llm.judge).toHaveBeenCalledWith({ tier: 'B', question: 'Are paid orders unusually low?', data: { m: { total: { paid: 1, lp1: 500 } } } });
      expect(metric.run).toHaveBeenCalledTimes(1);
    });

    it('a B dry run below minSample skips without calling the model', async () => {
      const metric = readTool('query_metric', () => ({ total: { paid: 1, lp1: 10 } }));
      const llm = fakeLlm();
      const out = (await setup({ readTools: [metric], llm }).tools.draft_watch.run(input({ spec: bSpec() }))) as any;
      expect(out.current).toMatchObject({ result: null, outcome: 'skipped', values: { 'm.total.lp1': 10 } });
      expect(llm.judge).not.toHaveBeenCalled();
    });

    it('a B dry run reports a missing model, an exhausted allowance and a failed call', async () => {
      const noModel = (await setup().tools.draft_watch.run(input({ spec: bSpec() }))) as any;
      expect(noModel.current).toMatchObject({ result: null, outcome: 'error', error: NO_MODEL_ERROR });
      const over = (await setup({ llm: fakeLlm({ kind: 'over-budget' }) }).tools.draft_watch.run(input({ spec: bSpec() }))) as any;
      expect(over.current).toMatchObject({ result: null, outcome: 'skipped', error: BUDGET_EXHAUSTED_RUN });
      const failed = (await setup({ llm: fakeLlm({ kind: 'failed', error: 'The AI model call failed.' }) }).tools.draft_watch.run(input({ spec: bSpec() }))) as any;
      expect(failed.current).toMatchObject({ result: null, outcome: 'error', error: 'The AI model call failed.' });
      const unsure = (await setup({ llm: fakeLlm({ kind: 'verdict', alert: null, reason: 'Not enough data https://x.example/a' }) }).tools.draft_watch.run(input({ spec: bSpec() }))) as any;
      expect(unsure.current).toEqual({ result: null, outcome: 'skipped', values: { verdict: null, reason: 'Not enough data [link]' } });
    });

    it('draft of a C spec runs the observe steps but never the model', async () => {
      const metric = readTool('query_metric');
      const llm = fakeLlm();
      const { tools } = setup({ readTools: [metric], llm });
      const withObserve = cSpec({ observe: [{ id: 'm', tool: 'query_metric', args: { startDate: '$today-1', endDate: '$today-1' } }] });
      const out = (await tools.draft_watch.run(input({ spec: withObserve }))) as any;
      expect(out.valid).toBe(true);
      expect(out.reading).toBe('Investigates: Check that checkout works.');
      expect(out.backtest).toBeNull();
      expect(out.backtestNote).toBe(NO_AI_BACKTEST_NOTE);
      expect(out.current).toMatchObject({ result: null, outcome: 'not-run' });
      expect(out.current.note).toMatch(/AI investigation/);
      expect(metric.run).toHaveBeenCalledTimes(1);
      const empty = (await tools.draft_watch.run(input({ spec: cSpec() }))) as any;
      expect(empty.valid).toBe(true);
      expect(llm.judge).not.toHaveBeenCalled();
    });

    it('save_watch preview shows the AI reading and the no-backtest note', async () => {
      const metric = readTool('query_metric');
      const llm = fakeLlm();
      const { tools } = setup({ readTools: [metric], llm });
      const preview = await tools.save_watch.preview!(input({ spec: bSpec() }));
      const rows = Object.fromEntries(preview.changes.map((c) => [c.field, c.after]));
      expect(rows.Rule).toBe('Asks: Are paid orders unusually low?');
      expect(rows.Backtest).toBe(NO_AI_BACKTEST_NOTE);
      expect(preview.note).toBeUndefined();
      expect(llm.judge).not.toHaveBeenCalled();
      expect(metric.run).not.toHaveBeenCalled();
    });

    it('update from A to C validates by the new tier', async () => {
      const repo = fakeRepo([watchView()]);
      const { tools } = setup({ repo, llm: fakeLlm() });
      const hourly = cSpec({ schedule: { cron: '0 * * * *', timezone: 'UTC' } });
      const preview = await tools.update_watch.preview!({ id: 'w1', spec: hourly });
      expect(preview.note).toMatch(/6 hours/);
      await expect(tools.update_watch.run({ id: 'w1', spec: hourly })).rejects.toThrow(/6 hours/);
      expect(repo.update).not.toHaveBeenCalled();

      const ok = await tools.update_watch.preview!({ id: 'w1', spec: cSpec() });
      expect(ok.note).toBeUndefined();
      expect(ok.changes.find((c) => c.field === 'Rule')).toMatchObject({ before: 'm.total.paid < 5', after: 'Investigates: Check that checkout works.' });
      expect(ok.changes.find((c) => c.field === 'Backtest')?.after).toBe(NO_AI_BACKTEST_NOTE);
      await tools.update_watch.run({ id: 'w1', spec: cSpec() });
      expect(repo.update.mock.calls[0][1].spec.judge).toEqual({ tier: 'C', task: 'Check that checkout works.' });
    });

    it('the spec guide explains the tiers', () => {
      const text = setup().tools.draft_watch.description;
      expect(text).toContain('lowest tier');
      expect(text).toContain('{ tier: "B", question, observeIds, minSample? }');
      expect(text).toContain('{ tier: "C", task }');
      expect(text).toMatch(/AI allowance/);
    });

    it('the spec guide points probe watches at the numeric fields', () => {
      const text = setup().tools.draft_watch.description;
      expect(text).toContain('probe_url');
      expect(text).toContain('p.status');
      expect(text).toContain('p.failedChecks');
      expect(text).toMatch(/0 when there was no response/);
    });
  });
});

describe('event watch timezone', () => {
  const eventSpec = (events: Record<string, unknown> = {}) => ({
    trigger: { events: { actions: ['page.deleted'], ...events } },
    observe: [],
    judge: { tier: 'A', rule: { cmp: '>', left: { path: 'event.context.pages.0.visits3d' }, right: { num: 10 } } },
    notify: { channels: [{ type: 'me' }] },
  });

  it('fills the site timezone on save when the trigger has none', async () => {
    const { tools, repo } = setup({ features: ['AGENT_WATCHES', 'PAGES'], siteTimezone: 'Asia/Shanghai' });
    await tools.save_watch.run(input({ spec: eventSpec() }));
    expect((repo.create.mock.calls[0][0] as any).spec.trigger.events.timezone).toBe('Asia/Shanghai');
  });

  it('starts the cursor at the newest audit entry on save, and keeps it on update', async () => {
    const { tools, repo } = setup({ features: ['AGENT_WATCHES', 'PAGES'] });
    await tools.save_watch.run(input({ spec: eventSpec() }));
    expect((repo.create.mock.calls[0][0] as any).eventCursor).toBe(41n);

    const existing = watchView({ spec: eventSpec({ timezone: 'UTC' }) as any, eventCursor: '7' });
    const withWatch = setup({ features: ['AGENT_WATCHES', 'PAGES'], repo: fakeRepo([existing]) });
    await withWatch.tools.update_watch.run({ id: 'w1', spec: eventSpec({ actions: ['page.*'] }) });
    expect(withWatch.repo.update.mock.calls[0][1]).not.toHaveProperty('eventCursor');

    const scheduled = setup({ features: ['AGENT_WATCHES', 'PAGES'], repo: fakeRepo([watchView()]) });
    await scheduled.tools.update_watch.run({ id: 'w1', spec: eventSpec() });
    expect(scheduled.repo.update.mock.calls[0][1].eventCursor).toBe(41n);
  });

  it('keeps an explicit timezone and rejects an unknown one', async () => {
    const { tools, repo } = setup({ features: ['AGENT_WATCHES', 'PAGES'] });
    await tools.save_watch.run(input({ spec: eventSpec({ timezone: 'Europe/Berlin' }) }));
    expect((repo.create.mock.calls[0][0] as any).spec.trigger.events.timezone).toBe('Europe/Berlin');
    await expect(tools.save_watch.run(input({ spec: eventSpec({ timezone: 'Nowhere/City' }) }))).rejects.toThrow(/timezone/);
  });
});

describe('event watch draft, resume and runs', () => {
  const eventSpec = (over: Record<string, unknown> = {}) => ({
    trigger: { events: { actions: ['page.deleted', 'page.unpublished', 'page.slug_changed'], timezone: 'UTC' } },
    observe: [],
    judge: { tier: 'A', rule: { cmp: '>', left: { path: 'event.context.pages.0.visits3d' }, right: { num: 0 } } },
    notify: { channels: [{ type: 'me' }] },
    ...over,
  });
  const entry = (seq: number, occurredAt: string, visits3d: number, action = 'page.deleted') => ({
    id: `a${seq}`,
    seq: String(seq),
    occurredAt,
    actorKind: 'session',
    actorUserId: 'u1',
    apiKeyId: null,
    agentActionId: null,
    actorLabel: 'Ann',
    ip: '1.2.3.4',
    userAgent: 'curl',
    action,
    entityType: 'page',
    entityId: `p${seq}`,
    entityLabel: `Landing ${seq}`,
    summary: 'Deleted page',
    changes: null,
    context: { scoped: true, funnelIds: ['f1'], pages: [{ pageId: `p${seq}`, url: `https://shop.example/l${seq}`, funnelId: 'f1', visits3d, adVisits3d: 0 }] },
    requestPath: null,
  }) as any;
  const seeded = [entry(30, '2026-12-01T08:00:00.000Z', 12), entry(20, '2026-11-25T08:00:00.000Z', 0, 'page.unpublished'), entry(10, '2026-11-12T08:00:00.000Z', 4, 'page.slug_changed')];
  const PAGE_USER = ['AGENT_WATCHES', 'PAGES'];

  it('draft shows the trigger reading, tests the newest change and backtests the seeded changes', async () => {
    const history = vi.fn(async (q: any) => seeded.slice(0, q.limit));
    const { tools } = setup({ features: PAGE_USER, history, readTools: [] });
    const out: any = await tools.draft_watch.run(input({ name: 'Live page guard', sentence: 'Tell me when a page with traffic is removed', spec: eventSpec() }));
    expect(out.valid).toBe(true);
    expect(out.trigger).toBe('When: page deleted, page unpublished, page slug changed');
    expect(out.schedule).toBeNull();
    expect(out.reading).toBe('event.context.pages.0.visits3d > 0');
    expect(out.current).toMatchObject({ result: true, outcome: 'alert', change: { seq: '30', action: 'page.deleted', entityLabel: 'Landing 30', actor: 'Ann' } });
    expect(out.backtest).toMatchObject({ supported: true, evaluations: 3, alerts: ['2026-11-12 08:00', '2026-12-01 08:00'] });
    expect(out.backtest.summary).toContain('would have alerted 2 times in 3 matching changes');
    expect(history.mock.calls[0][0]).toMatchObject({
      actions: ['page.deleted', 'page.unpublished', 'page.slug_changed'],
      since: new Date('2026-11-02T10:00:00.000Z'),
      limit: 1,
    });
    expect(history.mock.calls.some(([q]: any) => q.limit === 500)).toBe(true);
  });

  it('save preview shows the trigger and the event backtest', async () => {
    const { tools } = setup({ features: PAGE_USER, history: async () => seeded, readTools: [] });
    const preview = await tools.save_watch.preview!(input({ spec: eventSpec() }));
    expect(preview.changes.find((c) => c.field === 'Schedule')?.after).toBe('When: page deleted, page unpublished, page slug changed');
    expect(preview.changes.find((c) => c.field === 'Backtest')?.after).toContain('2 times in 3 matching changes');
  });

  it('draft says when no change matched recently, and passes the change to a tier B question', async () => {
    const empty = setup({ features: PAGE_USER, history: async () => [], readTools: [] });
    const none: any = await empty.tools.draft_watch.run(input({ spec: eventSpec() }));
    expect(none.current).toEqual({ result: null, outcome: 'not-run', values: {}, note: NO_RECENT_CHANGE });

    const judge = vi.fn(async (_input: unknown): Promise<LlmJudgeResult> => ({ kind: 'verdict', alert: false, reason: 'No traffic.' }) as any);
    const b = setup({ features: PAGE_USER, history: async () => seeded, readTools: [], llm: { judge } as any });
    const out: any = await b.tools.draft_watch.run(input({ spec: eventSpec({ judge: { tier: 'B', question: 'Was the page live?', observeIds: [] } }) }));
    expect(judge.mock.calls[0][0]).toMatchObject({ tier: 'B', data: { event: { entityLabel: 'Landing 30', context: { pages: [{ visits3d: 12 }] } } } });
    expect((judge.mock.calls[0][0] as any).data.event).not.toHaveProperty('ip');
    expect(out.current.change.seq).toBe('30');
  });

  it('resuming an event watch moves its cursor to now, so paused changes never alert', async () => {
    const repo = fakeRepo([watchView({ state: 'paused', pausedReason: 'x', spec: eventSpec() as any, eventCursor: '7' })]);
    const { tools } = setup({ features: PAGE_USER, repo });
    await tools.pause_watch.run({ id: 'w1', paused: false });
    expect(repo.update.mock.calls[0][1]).toMatchObject({ state: 'ok', eventCursor: 41n });

    const scheduled = fakeRepo([watchView({ state: 'paused', pausedReason: 'x' })]);
    await setup({ repo: scheduled }).tools.pause_watch.run({ id: 'w1', paused: false });
    expect(scheduled.update.mock.calls[0][1]).not.toHaveProperty('eventCursor');
  });

  it('list_watches shows the trigger, and run data needs the trigger permissions', async () => {
    const runRow = { id: 'r1', watchId: 'w1', startedAt: NOW.toISOString(), ms: 1, outcome: 'alert', values: { entries: 1, alerted: [{ key: 'page:p30', action: 'page.deleted', entityLabel: 'Landing 30' }], skipped: 0 }, observation: null, error: null, notified: null };
    const repo = fakeRepo([watchView({ spec: eventSpec() as any })]);
    repo.listRuns.mockResolvedValue([runRow] as any);
    const owner = setup({ features: PAGE_USER, repo });
    const listed: any = await owner.tools.list_watches.run({});
    expect(listed.watches[0].trigger).toBe('When: page deleted, page unpublished, page slug changed');
    expect(((await owner.tools.list_watch_runs.run({ id: 'w1' })) as any).runs[0].values.alerted[0].entityLabel).toBe('Landing 30');
    const other = setup({ features: ['AGENT_WATCHES'], repo });
    expect(((await other.tools.list_watch_runs.run({ id: 'w1' })) as any).runs[0].values).toBeNull();
  });

  it('the spec guide lists the action groups from the registry, the event fields and two examples', () => {
    const text = setup().tools.draft_watch.description;
    expect(text).toContain('page.* (needs PAGES): page.created');
    expect(text).toContain('role.* (needs SETTINGS_USERS)');
    expect(text).not.toMatch(/page\.\* \(needs PAGES\)[^;]*page\.content_saved/);
    expect(text).toContain('event.context.pages');
    expect(text).toContain('"$event.entityId"');
    expect(text).toContain('defaults to the store timezone');
    expect(text).toContain('"event.context.pages.0.visits3d"');
    expect(text).toContain('tell me when someone changes a role');
    expect(text).toMatch(/about 15 s/);
    expect(text).not.toContain('\u2014');
  });
});

describe('collection watches', () => {
  const pagesList = Array.from({ length: 7 }, (_, i) => ({ pageId: `p${i + 1}`, name: `Page ${i + 1}`, url: `https://shop.example/p${i + 1}` }));
  const collectionSpec = (over: Record<string, unknown> = {}) => ({
    schedule: { cron: '*/15 * * * *', timezone: 'UTC' },
    forEach: { tool: 'list_live_pages', args: { days: 3 }, key: 'pageId' },
    observe: [{ id: 'p', tool: 'probe_url', args: { url: '$item.url' } }],
    judge: { tier: 'A', rule: { cmp: '!=', left: { path: 'p.status' }, right: { num: 200 } } },
    notify: { channels: [{ type: 'me' }] },
    ...over,
  });
  const tools = () => {
    const list = readTool('list_live_pages', () => ({ pages: pagesList, truncated: false }));
    const probe = readTool('probe_url', ({ url }) => ({ url, status: url.endsWith('p2') ? 404 : 200 }));
    return { list, probe };
  };

  it('draft reads the collection, tries the first items and has no backtest', async () => {
    const { list, probe } = tools();
    const { tools: t } = setup({ readTools: [list, probe] });
    const out = (await t.draft_watch.run(input({ spec: collectionSpec() }))) as any;
    expect(out.valid).toBe(true);
    expect(out.forEach).toBe('For each item of list_live_pages (by pageId, up to 50 per run)');
    expect(list.run).toHaveBeenCalledWith({ days: 3 });
    expect(out.current.items.map((i: any) => [i.key, i.outcome])).toEqual([
      ['item:p1', 'ok'],
      ['item:p2', 'alert'],
      ['item:p3', 'ok'],
    ]);
    expect(out.current.result).toBe(true);
    expect(out.current.note).toBe('The list has 7 items now; each run checks up to 50. Tried the first 3.');
    expect(out.backtest).toBeNull();
    expect(out.backtestNote).toBe(NO_FOREACH_BACKTEST_NOTE);
    const preview = await t.save_watch.preview!(input({ spec: collectionSpec() }));
    expect(preview.changes.find((c) => c.field === 'Backtest')?.after).toBe(NO_FOREACH_BACKTEST_NOTE);
  });

  it('draft rejects a collection tool the user cannot use and a list tool that returns no list', async () => {
    const { probe } = tools();
    const bad = await setup({ readTools: [probe] }).tools.draft_watch.run(input({ spec: collectionSpec() }));
    expect((bad as any).errors).toContain('forEach: list_live_pages is not a read tool you can use.');
    const odd = readTool('list_live_pages', () => ({ total: 7 }));
    const out = (await setup({ readTools: [odd, probe] }).tools.draft_watch.run(input({ spec: collectionSpec() }))) as any;
    expect(out.current).toMatchObject({ outcome: 'error', error: 'forEach: list_live_pages did not return a list.' });
  });

  it('a new spec resets the rotation', async () => {
    const { list, probe } = tools();
    const repo = fakeRepo([watchView({ spec: collectionSpec() as any })]);
    const { tools: t } = setup({ readTools: [list, probe], repo });
    await t.update_watch.run({ id: 'w1', spec: collectionSpec({ cooldownMinutes: 30 }) });
    expect(repo.update.mock.calls[0][1]).toMatchObject({ foreachState: null });
  });

  it('the spec guide explains forEach with live page examples', () => {
    const text = setup().tools.draft_watch.description;
    expect(text).toContain('forEach { tool, args, key, limit? }');
    expect(text).toContain('"$item.<field>"');
    expect(text).toContain('forEach: { tool: "list_live_pages", args: { days: 3, minVisits: 1 }, key: "pageId" }');
    expect(text).toContain('"$item.nextStepUrl"');
    expect(text).toContain('get_page_links');
    expect(text).toContain('forEach: { tool: "list_live_links", args: { days: 3, minVisits: 0, limit: 500 }, key: "key" }');
    expect(text).toContain('Items that were not in the list at the previous run are checked first');
    expect(text).toContain('split the watch by funnelId or host');
    expect(text).toContain('forEach: { tool: "list_not_found_hits", args: { minutes: 60, adOnly: true }, key: "key" }');
    expect(text).not.toContain('\u2014');
  });
});

describe('goals', () => {
  const twoWatches = (second: Record<string, unknown> = {}) => ({
    text: 'Look after my paid orders',
    watches: [input(), input({ name: 'Orders', sentence: 'Orders keep coming', ...second })],
  });

  it('create_goal is a write titled Start goal', () => {
    const { tools } = setup();
    expect(tools.create_goal).toMatchObject({ kind: 'write', title: 'Start goal' });
    expect(tools.create_goal.destructive).toBeFalsy();
    expect(tools.list_goals.kind).toBe('read');
  });

  it('create_goal preview lists the goal and one block per watch, and an invalid watch makes it unsavable', async () => {
    const { tools } = setup();
    const preview = await tools.create_goal.preview!(twoWatches({ spec: spec({ observe: [{ id: 'o', tool: 'list_orders', args: {} }], judge: { tier: 'A', rule: { cmp: '>', left: { count: 'o.items' }, right: { num: 0 } } } }) }));
    const rows = preview.changes.map((c) => [c.field, c.after]);
    expect(rows[0]).toEqual(['Goal', 'Look after my paid orders']);
    expect(rows).toContainEqual(['Watch 1', 'Paid drop']);
    expect(rows).toContainEqual(['Watch 1 schedule', expect.stringContaining('0 9 * * *')]);
    expect(rows).toContainEqual(['Watch 1 rule', 'm.total.paid < 5']);
    expect(rows).toContainEqual(['Watch 1 channels', 'Me (Email)']);
    expect(rows).toContainEqual(['Watch 1 backtest', expect.stringContaining('would not have alerted')]);
    expect(rows).toContainEqual(['Watch 2', 'Orders']);
    expect(preview.note).toContain('cannot be started');
    expect(preview.note).toContain('Watch 2 (Orders)');
    expect(preview.note).toContain('list_orders');
    expect(preview.note).not.toContain('Watch 1');
  });

  it('create_goal preview splits the backtest budget across the watches', async () => {
    vi.useFakeTimers({ now: NOW });
    const metric = readTool('query_metric', () => new Promise(() => {}));
    const { tools } = setup({ readTools: [metric] });
    const pending = tools.create_goal.preview!(twoWatches({ spec: spec({ cooldownMinutes: 30 }) }));
    await vi.advanceTimersByTimeAsync(15_001);
    const preview = await pending;
    const backtests = preview.changes.filter((c) => c.field.endsWith('backtest')).map((c) => c.after);
    expect(backtests).toHaveLength(2);
    for (const text of backtests) expect(text).toContain('8 s limit');
  });

  it('create_goal runs: goal and agent-managed watches, owner, conversation and event cursor', async () => {
    const events = spec({ schedule: undefined, trigger: { events: { actions: ['page.deleted'] } }, observe: [], judge: { tier: 'A', rule: { cmp: '>', left: { num: 1 }, right: { num: 0 } } } });
    const { tools, goals } = setup({ features: ['AGENT_WATCHES', 'PAGES'], conversationId: 'c7' });
    const out = (await tools.create_goal.run(twoWatches({ spec: events }))) as any;
    const [goalInput, watches] = goals.create.mock.calls[0];
    expect(goalInput).toMatchObject({ ownerId: 'u2', conversationId: 'c7', text: 'Look after my paid orders', now: NOW, watchLimit: MAX_WATCHES });
    expect(watches).toHaveLength(2);
    expect(watches[0]).toMatchObject({ name: 'Paid drop', linkOrigin: 'https://admin.example' });
    expect(watches[0].nextRunAt.toISOString()).toBe('2026-12-03T09:00:00.000Z');
    expect(watches[0].eventCursor).toBeUndefined();
    expect(watches[1]).toMatchObject({ name: 'Orders', eventCursor: 41n });
    expect(watches[1].spec.trigger.events.timezone).toBe('Asia/Shanghai');
    expect(out).toMatchObject({ goal: { id: 'g_new' }, watches: [{ id: 'w_g0', name: 'Paid drop' }, { id: 'w_g1', name: 'Orders' }] });
  });

  it('create_goal refuses an invalid watch and passes the limit errors on', async () => {
    const { tools, goals } = setup();
    const orders = spec({ observe: [{ id: 'o', tool: 'list_orders', args: {} }], judge: { tier: 'A', rule: { cmp: '>', left: { count: 'o.items' }, right: { num: 0 } } } });
    await expect(tools.create_goal.run(twoWatches({ spec: orders }))).rejects.toThrow(/Watch 2 \(Orders\).*list_orders/);
    expect(goals.create).not.toHaveBeenCalled();
    const full = setup({ goals: fakeGoals([], new GoalLimitError('This store already has 20 active goals. Delete one first.')) });
    await expect(full.tools.create_goal.run(twoWatches())).rejects.toThrow(ToolAccessError);
    await expect(full.tools.create_goal.run(twoWatches())).rejects.toThrow(/20 active goals/);
  });

  it('create_goal takes 1 to 6 watches', async () => {
    const { tools } = setup();
    await expect(tools.create_goal.run({ text: 'x', watches: [] })).rejects.toThrow();
    await expect(tools.create_goal.run({ text: 'x', watches: Array.from({ length: 7 }, () => input()) })).rejects.toThrow();
  });

  it('save_watch with a goalId adds an agent-managed watch to the caller goal only', async () => {
    const goals = fakeGoals([goalView({ id: 'g1', ownerId: 'u2' }), goalView({ id: 'g2', ownerId: 'u1', text: 'Alice goal' })]);
    const { tools, repo } = setup({ goals });
    const mine = await tools.save_watch.preview!(input({ goalId: 'g1' }));
    expect(mine.changes).toContainEqual({ field: 'Goal', before: null, after: 'Look after my live pages' });
    expect(mine.note).toBeUndefined();
    await tools.save_watch.run(input({ goalId: 'g1' }));
    expect(repo.create.mock.calls[0][0]).toMatchObject({ goalId: 'g1', managedBy: 'agent' });

    const theirs = await tools.save_watch.preview!(input({ goalId: 'g2' }));
    expect(theirs.note).toContain('not one of your goals');
    await expect(tools.save_watch.run(input({ goalId: 'g2' }))).rejects.toThrow(/not one of your goals/);
    await expect(tools.save_watch.run(input({ goalId: 'missing' }))).rejects.toThrow(/not one of your goals/);
    expect(repo.create).toHaveBeenCalledTimes(1);

    await tools.save_watch.run(input());
    expect(repo.create.mock.calls[1][0].goalId).toBeUndefined();
    expect(repo.create.mock.calls[1][0].managedBy).toBeUndefined();
  });

  it('a clicked update_watch by the goal owner keeps the goal and the agent management', async () => {
    const repo = fakeRepo([watchView({ ownerId: 'u2', goalId: 'g1', managedBy: 'agent' })]);
    const { tools } = setup({ repo, goals: fakeGoals([goalView({ id: 'g1', ownerId: 'u2' })]) });
    await tools.update_watch.run({ id: 'w1', spec: spec({ cooldownMinutes: 30 }) });
    const patch = repo.update.mock.calls[0][1];
    expect(patch).not.toHaveProperty('goalId');
    expect(patch).not.toHaveProperty('managedBy');
  });

  it('a clicked update_watch by someone else takes the watch out of the goal', async () => {
    const repo = fakeRepo([watchView({ ownerId: 'u1', goalId: 'g1', managedBy: 'agent' })]);
    const { tools } = setup({ repo, goals: fakeGoals([goalView({ id: 'g1', ownerId: 'u1' })]) });
    await tools.update_watch.run({ id: 'w1', name: 'Mine now' });
    expect(repo.update.mock.calls[0][1]).toMatchObject({ ownerId: 'u2', goalId: null, managedBy: null });
    const preview = await tools.update_watch.preview!({ id: 'w1', name: 'Mine now' });
    expect(preview.changes).toContainEqual({ field: 'Goal', before: 'Look after my live pages', after: '(none)' });
  });

  it('save_watch refuses a paused goal', async () => {
    const goals = fakeGoals([goalView({ id: 'g1', ownerId: 'u2', status: 'paused' })]);
    const { tools, repo } = setup({ goals });
    const preview = await tools.save_watch.preview!(input({ goalId: 'g1' }));
    expect(preview.note).toContain('That goal is paused');
    await expect(tools.save_watch.run(input({ goalId: 'g1' }))).rejects.toThrow(/That goal is paused/);
    expect(repo.create).not.toHaveBeenCalled();
  });
});

describe('goal policy (auto-apply)', () => {
  const slack = (url: string) => ({ type: 'slack', webhookUrl: url });
  const withChannels = (channels: unknown[]) => spec({ notify: { channels } }) as any;
  function goalSetup(opts: { watches?: WatchView[]; goal?: Partial<GoalView>; caller?: string; features?: string[] } = {}) {
    const repo = fakeRepo(opts.watches ?? [
      watchView({ id: 'w1', ownerId: 'u2', goalId: 'g1', managedBy: 'agent' }),
      watchView({ id: 'w2', ownerId: 'u2', goalId: 'g1', managedBy: 'agent', spec: withChannels([slack('https://hooks.slack.com/known'), { type: 'pairing', pairingId: 'p1' }, { type: 'email', recipients: ['B@x.com', 'a@x.com'] }]) }),
      watchView({ id: 'w3', ownerId: 'u2', spec: withChannels([slack('https://hooks.slack.com/other')]) }),
    ]);
    const goals = fakeGoals([goalView({ id: 'g1', ownerId: 'u2', ...opts.goal })]);
    return setup({ repo, goals, features: opts.features ?? ['AGENT_WATCHES', 'SETTINGS_NOTIFICATIONS'] });
  }

  it('update_watch and pause_watch declare autoApply; save, delete and create_goal do not', () => {
    const { tools } = goalSetup();
    expect(tools.update_watch.autoApply).toBeTypeOf('function');
    expect(tools.pause_watch.autoApply).toBeTypeOf('function');
    expect(tools.save_watch.autoApply).toBeUndefined();
    expect(tools.delete_watch.autoApply).toBeUndefined();
    expect(tools.create_goal.autoApply).toBeUndefined();
  });

  it('applies a change to an own goal watch that keeps exactly its own channels', async () => {
    const { tools } = goalSetup();
    expect(await tools.update_watch.autoApply!({ id: 'w1', name: 'Renamed' })).toBe(true);
    expect(await tools.update_watch.autoApply!({ id: 'w1', spec: spec({ cooldownMinutes: 30 }) })).toBe(true);
    expect(
      await tools.update_watch.autoApply!({
        id: 'w2',
        spec: withChannels([{ type: 'email', recipients: ['a@x.com', 'b@x.com'] }, { type: 'pairing', pairingId: 'p1' }, slack('https://hooks.slack.com/known')]),
      }),
    ).toBe(true);
  });

  it('an added or removed destination is a card, also one another goal watch already uses', async () => {
    const { tools } = goalSetup();
    expect(await tools.update_watch.autoApply!({ id: 'w1', spec: withChannels([slack('https://hooks.slack.com/new')]) })).toBe(false);
    expect(await tools.update_watch.autoApply!({ id: 'w1', spec: withChannels([{ type: 'me' }, slack('https://hooks.slack.com/known')]) })).toBe(false);
    expect(await tools.update_watch.autoApply!({ id: 'w1', spec: withChannels([slack('https://hooks.slack.com/known')]) })).toBe(false);
    expect(await tools.update_watch.autoApply!({ id: 'w2', spec: withChannels([slack('https://hooks.slack.com/known'), { type: 'pairing', pairingId: 'p1' }]) })).toBe(false);
  });

  it('a spec copied from get_watch with its redacted channels unchanged auto-applies and keeps the stored values', async () => {
    const { tools, repo } = goalSetup();
    const copy = ((await tools.get_watch.run({ id: 'w2' })) as any).spec;
    expect(JSON.stringify(copy)).not.toContain('/known');
    expect(await tools.update_watch.autoApply!({ id: 'w2', spec: { ...copy, cooldownMinutes: 15 } })).toBe(true);
    await tools.update_watch.run({ id: 'w2', spec: { ...copy, cooldownMinutes: 15 } });
    const saved = repo.update.mock.calls[0]![1].spec;
    expect(saved.cooldownMinutes).toBe(15);
    expect(saved.notify.channels[0]).toEqual(slack('https://hooks.slack.com/known'));
  });

  it('a redacted value that matches no stored channel is refused', async () => {
    const { tools, repo } = goalSetup();
    const bad = withChannels([slack('https://hooks.slack.com/[redacted]x')]);
    expect(await tools.update_watch.autoApply!({ id: 'w2', spec: bad })).toBe(false);
    await expect(tools.update_watch.run({ id: 'w2', spec: bad })).rejects.toThrow(/\[redacted\]/);
    await expect(tools.save_watch.run(input({ spec: bad }))).rejects.toThrow(/\[redacted\]/);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('an invalid spec is a card, so its errors show there', async () => {
    const { tools } = goalSetup();
    const bad = spec({ observe: [{ id: 'o', tool: 'list_orders', args: {} }], judge: { tier: 'A', rule: { cmp: '>', left: { count: 'o.items' }, right: { num: 0 } } } });
    expect(await tools.update_watch.autoApply!({ id: 'w1', spec: bad })).toBe(false);
  });

  it('pause_watch applies both directions on an own goal watch', async () => {
    const { tools } = goalSetup();
    expect(await tools.pause_watch.autoApply!({ id: 'w1', paused: true })).toBe(true);
    expect(await tools.pause_watch.autoApply!({ id: 'w1', paused: false })).toBe(true);
  });

  it('a person-created watch always proposes', async () => {
    const { tools } = goalSetup();
    expect(await tools.update_watch.autoApply!({ id: 'w3', name: 'x' })).toBe(false);
    expect(await tools.pause_watch.autoApply!({ id: 'w3', paused: true })).toBe(false);
    const attached = goalSetup({ watches: [watchView({ id: 'w1', ownerId: 'u2', goalId: 'g1', managedBy: null })] });
    expect(await attached.tools.pause_watch.autoApply!({ id: 'w1', paused: true })).toBe(false);
  });

  it('another owner\'s goal always proposes, also for an admin', async () => {
    const { tools } = goalSetup({ goal: { ownerId: 'u1' }, features: ['AGENT_WATCHES', 'SETTINGS_NOTIFICATIONS', 'SETTINGS_AGENT'] });
    expect(await tools.update_watch.autoApply!({ id: 'w1', name: 'x' })).toBe(false);
    expect(await tools.pause_watch.autoApply!({ id: 'w1', paused: true })).toBe(false);
    const otherWatchOwner = goalSetup({ watches: [watchView({ id: 'w1', ownerId: 'u1', goalId: 'g1', managedBy: 'agent' })] });
    expect(await otherWatchOwner.tools.pause_watch.autoApply!({ id: 'w1', paused: true })).toBe(false);
  });

  it('a Run click by another admin between the check and the apply leaves the watch alone', async () => {
    const watches = [watchView({ id: 'w1', ownerId: 'u2', goalId: 'g1', managedBy: 'agent' })];
    const repo = fakeRepo(watches);
    const { tools } = setup({ repo, goals: fakeGoals([goalView({ id: 'g1', ownerId: 'u2' })]) });
    const actions = { recordAppliedAction: vi.fn(), finishAction: vi.fn() };
    const apply = createApplier({ repository: () => actions as any, conversationId: 'c1', userId: 'u2', now: () => NOW, record: () => undefined });
    const args = { id: 'w1', name: 'Renamed by the assistant' };
    expect(await tools.update_watch.autoApply!(args)).toBe(true);
    // Admin u1 runs an update_watch card: the watch leaves the goal and becomes theirs.
    watches[0] = { ...watches[0], ownerId: 'u1', goalId: null, managedBy: null };
    expect(await apply(tools.update_watch, args)).toEqual({ error: POLICY_CHANGED_ERROR });
    expect(repo.update).not.toHaveBeenCalled();
    expect(actions.recordAppliedAction).not.toHaveBeenCalled();
  });

  it('a paused goal, a missing goal or a missing watch proposes', async () => {
    expect(await goalSetup({ goal: { status: 'paused' } }).tools.pause_watch.autoApply!({ id: 'w1', paused: true })).toBe(false);
    expect(await goalSetup({ goal: { id: 'other' } }).tools.pause_watch.autoApply!({ id: 'w1', paused: true })).toBe(false);
    await expect(goalSetup().tools.pause_watch.autoApply!({ id: 'missing', paused: true })).resolves.toBe(false);
    await expect(goalSetup().tools.pause_watch.autoApply!({ id: 'w1' })).resolves.toBe(false);
  });
});

describe('goals (continued)', () => {
  it('list_goals shows own goals, or every goal with Settings: Agent, with their watches', async () => {
    const goals = fakeGoals([
      goalView({ id: 'g1', ownerId: 'u2', lastReviewNote: 'Checked links.' }),
      goalView({ id: 'g2', ownerId: 'u1', text: 'Alice goal', reviewState: 'no_model' }),
    ]);
    const repo = fakeRepo([
      watchView({ id: 'w1', goalId: 'g1', managedBy: 'agent', name: 'Links' }),
      watchView({ id: 'w2', goalId: 'g2', managedBy: 'agent', name: 'Pages', state: 'alerting' }),
      watchView({ id: 'w3', name: 'Mine' }),
    ]);
    const own = (await setup({ goals, repo }).tools.list_goals.run({})) as any;
    expect(goals.list.mock.calls[0][0]).toEqual({ ownerId: 'u2' });
    expect(own.goals.map((g: any) => g.id)).toEqual(['g1']);
    expect(own.goals[0]).toMatchObject({
      text: 'Look after my live pages',
      owner: 'bob@example.com (you)',
      status: 'active',
      reviewState: 'ok',
      lastReviewNote: 'Checked links.',
      watches: [{ id: 'w1', name: 'Links', state: 'ok', managedBy: 'agent' }],
    });
    expect(own.max).toBe(20);

    const admin = (await setup({ goals, repo, features: ['AGENT_WATCHES', 'SETTINGS_AGENT'] }).tools.list_goals.run({})) as any;
    expect(admin.goals.map((g: any) => g.id)).toEqual(['g1', 'g2']);
    expect(admin.goals[1]).toMatchObject({ owner: 'Alice', reviewState: 'no_model', watches: [{ id: 'w2', state: 'alerting' }] });
  });

  it('list_goals shows a review note only to the owner or a viewer who sees every funnel and can read every goal watch', async () => {
    const goals = fakeGoals([goalView({ id: 'g2', ownerId: 'u1', lastReviewNote: 'Alice note.' }), goalView({ id: 'g1', ownerId: 'u2', lastReviewNote: 'Bob note.' })]);
    const repo = fakeRepo([watchView({ id: 'w2', ownerId: 'u1', goalId: 'g2', managedBy: 'agent' }), watchView({ id: 'w1', ownerId: 'u2', goalId: 'g1', managedBy: 'agent' })]);
    const notes = async (features: string[], allFunnels: boolean) =>
      ((await setup({ goals, repo, features, allFunnels }).tools.list_goals.run({})) as any).goals.map((g: any) => [g.id, g.lastReviewNote]);
    expect(await notes(['AGENT_WATCHES', 'SETTINGS_AGENT', 'ANALYTICS'], true)).toEqual([['g2', 'Alice note.'], ['g1', 'Bob note.']]);
    expect(await notes(['AGENT_WATCHES', 'SETTINGS_AGENT'], true)).toEqual([['g2', null], ['g1', 'Bob note.']]);
    expect(await notes(['AGENT_WATCHES', 'SETTINGS_AGENT', 'ANALYTICS'], false)).toEqual([['g2', null], ['g1', 'Bob note.']]);
  });

  it('get_watch returns the full spec with hook credentials and webhook secrets redacted', async () => {
    const full = spec({
      forEach: { tool: 'list_live_pages', args: { funnelId: 'f7', days: 3 }, key: 'pageId' },
      notify: { channels: [{ type: 'me' }, { type: 'webhook', url: 'https://in.example.com/w?token=abc', secret: 'shh' }, { type: 'slack', webhookUrl: 'https://hooks.slack.com/services/xyz' }] },
      cooldownMinutes: 45,
    }) as any;
    const repo = fakeRepo([watchView({ id: 'w1', ownerId: 'u1', goalId: 'g1', managedBy: 'agent', spec: full })]);
    const { tools } = setup({ repo, allFunnels: false, features: ['AGENT_WATCHES'] });
    expect(tools.get_watch.kind).toBe('read');
    const out = (await tools.get_watch.run({ id: 'w1' })) as any;
    expect(out).toMatchObject({ id: 'w1', name: 'Paid drop', sentence: 'Tell me when paid orders drop below 5', state: 'ok', owner: 'Alice', goalId: 'g1', managedBy: 'agent' });
    expect(out.spec.forEach).toEqual(full.forEach);
    expect(out.spec.cooldownMinutes).toBe(45);
    expect(out.spec.observe).toEqual(full.observe);
    expect(JSON.stringify(out)).not.toMatch(/shh|abc|xyz/);
    expect(out.spec.notify.channels[1]).toEqual({ type: 'webhook', url: 'https://in.example.com/[redacted:1]', secret: '[redacted:1]' });
    await expect(tools.get_watch.run({ id: 'missing' })).rejects.toThrow('Watch not found.');
  });

  it('update_watch tells the model to read get_watch first', () => {
    const { tools } = setup();
    expect(tools.update_watch.description).toContain('get_watch');
    expect(tools.update_watch.description).toContain('exactly the same channels');
  });

  it('list_watches names the goal of a watch', async () => {
    const repo = fakeRepo([watchView({ goalId: 'g1', managedBy: 'agent' })]);
    const out = (await setup({ repo }).tools.list_watches.run({})) as any;
    expect(out.watches[0]).toMatchObject({ goalId: 'g1', managedBy: 'agent' });
  });
});
