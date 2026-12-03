import { describe, it, expect, vi } from 'vitest';
import { getCurrentPrincipal, getCurrentTenantId } from '@/lib/tenant/context';
import { ToolAccessError, type AgentTool } from '../loop';
import { runWatch, type WatchRunDeps } from './runner';
import { deliverWatchNotification } from './notify';
import type { WatchRunView, WatchView } from './types';

const NOW = new Date('2026-12-02T10:00:00Z');
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);
const principal = { kind: 'user', userId: 'u1', tenantId: 't1', permissions: { has: () => true } } as any;

const spec = (over: Record<string, any> = {}) => ({
  schedule: { cron: '*/5 * * * *', timezone: 'UTC' },
  observe: [{ id: 'm', tool: 'query_metric', args: { startDate: '$today-1', endDate: '$today-1' } }],
  judge: {
    tier: 'A',
    rule: { cmp: '<', left: { path: 'm.total.paid' }, right: { num: 5 } },
    minSample: { path: 'm.total.lp1', min: 100 },
  },
  notify: { channels: [{ type: 'me' }] },
  cooldownMinutes: 60,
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
  linkOrigin: 'https://admin.example',
  eventCursor: null,
  foreachState: null,
  goalId: null,
  managedBy: null,
  createdAt: NOW.toISOString(),
  updatedAt: NOW.toISOString(),
  ...over,
});

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v);

function fakeRepo(initial: WatchView) {
  const runs: WatchRunView[] = [];
  const state = { watch: initial, deleted: false };
  return {
    runs,
    state,
    finishRun: vi.fn(async (watchId: string, patch: Record<string, any>, run: Omit<WatchRunView, 'id' | 'watchId'>) => {
      if (state.deleted) return null;
      const applied = state.watch.state !== 'paused';
      if (applied) {
        const next: Record<string, any> = { ...state.watch };
        for (const [k, v] of Object.entries(patch)) if (v !== undefined) next[k] = iso(v);
        state.watch = next as WatchView;
      }
      const created = { id: `r${runs.length + 1}`, watchId, ...run };
      runs.push(created);
      return { run: created, applied };
    }),
    setRunNotified: vi.fn(async (runId: string, notified: any) => {
      const run = runs.find((r) => r.id === runId);
      if (run) run.notified = notified;
    }),
    lastDecisiveOutcome: vi.fn(async (_watchId: string) => {
      const hit = [...runs].reverse().find((r) => ['alert', 'recovered', 'ok'].includes(r.outcome));
      return hit ? hit.outcome : null;
    }),
  };
}

const metricTool = (result: unknown | (() => unknown)): AgentTool & { run: ReturnType<typeof vi.fn> } => ({
  name: 'query_metric',
  description: '',
  inputSchema: {} as any,
  kind: 'read',
  run: vi.fn(async () => (typeof result === 'function' ? (result as () => unknown)() : result)),
});

const metrics = (paid: number, lp1 = 500) => ({ range: {}, total: { paid, lp1 } });

function makeDeps(repo: ReturnType<typeof fakeRepo>, tools: AgentTool[], over: Partial<WatchRunDeps> = {}) {
  const deps = {
    repository: repo,
    tenantId: 't1',
    principalFor: vi.fn(async () => principal),
    toolsFor: vi.fn(async () => tools),
    notify: vi.fn(async () => [{ channel: 'Me', status: 'sent' }]),
    notifyAdmins: vi.fn(async () => {}),
    ...over,
  };
  return deps as WatchRunDeps & { [K in 'principalFor' | 'toolsFor' | 'notify' | 'notifyAdmins']: ReturnType<typeof vi.fn> };
}

async function step(repo: ReturnType<typeof fakeRepo>, deps: WatchRunDeps, at: Date) {
  return runWatch(repo.state.watch, deps, at);
}

describe('runWatch', () => {
  it('a tier A probe watch alerts when the site is unreachable or loops, and is ok when checks pass', async () => {
    const probeSpec = spec({
      observe: [{ id: 'p', tool: 'probe_url', args: { url: 'https://shop.example/lp', expect: { status: 200 } } }],
      judge: { tier: 'A', rule: { or: [{ cmp: '==', left: { path: 'p.status' }, right: { num: 0 } }, { cmp: '>', left: { path: 'p.failedChecks' }, right: { num: 0 } }] } },
    });
    const results = [
      { hops: [], final: null, status: 0, failedChecks: 1, checks: [{ name: 'status', ok: false, actual: null }], note: 'Request failed' },
      { hops: [{}, {}, {}, {}, {}], final: null, status: 0, failedChecks: 1, checks: [{ name: 'status', ok: false, actual: null }], note: 'Stopped after 5 hops' },
      { hops: [{}], final: { status: 200 }, status: 200, failedChecks: 0, checks: [{ name: 'status', ok: true, actual: 200 }], note: null },
    ];
    let i = 0;
    const tool: AgentTool = { name: 'probe_url', description: '', inputSchema: {} as any, kind: 'read', run: vi.fn(async () => results[i++]) };
    const repo = fakeRepo(watchView({ spec: probeSpec as any }));
    const deps = makeDeps(repo, [tool]);

    expect((await step(repo, deps, NOW))?.outcome).toBe('alert');
    expect((await step(repo, deps, minutes(5)))?.outcome).toBe('alert');
    expect((await step(repo, deps, minutes(10)))?.outcome).toBe('recovered');
    expect(tool.run).toHaveBeenCalledWith({ url: 'https://shop.example/lp', expect: { status: 200 } });
  });

  it('alert then reminder only after cooldown then recovered', async () => {
    const repo = fakeRepo(watchView());
    let paid = 2;
    const tool = metricTool(() => metrics(paid));
    const deps = makeDeps(repo, [tool]);

    const first = await step(repo, deps, NOW);
    expect(first?.outcome).toBe('alert');
    expect(repo.state.watch.state).toBe('alerting');
    expect(repo.state.watch.lastAlertAt).toBe(NOW.toISOString());
    expect(deps.notify).toHaveBeenCalledTimes(1);
    expect(deps.notify.mock.calls[0][1]).toBe('alert');
    const detail = deps.notify.mock.calls[0][2] as any;
    expect(detail.link).toBe('https://admin.example/agent/alerts/r1');
    expect(detail.reading).toBe('m.total.paid < 5');
    expect(detail.values).toEqual({ 'm.total.paid': 2 });
    expect(detail.window).toBe('2026-12-01');
    expect(repo.runs[0].notified).toEqual([{ channel: 'Me', status: 'sent' }]);
    expect(tool.run).toHaveBeenCalledWith({ startDate: '2026-12-01', endDate: '2026-12-01' });

    const second = await step(repo, deps, minutes(10));
    expect(second?.outcome).toBe('alert');
    expect(deps.notify).toHaveBeenCalledTimes(1);
    expect(repo.runs[1].notified).toBeNull();
    expect(repo.state.watch.lastAlertAt).toBe(NOW.toISOString());

    const third = await step(repo, deps, minutes(60));
    expect(third?.outcome).toBe('alert');
    expect(deps.notify).toHaveBeenCalledTimes(2);
    expect(deps.notify.mock.calls[1][1]).toBe('reminder');
    expect(repo.state.watch.lastAlertAt).toBe(minutes(60).toISOString());

    paid = 9;
    const fourth = await step(repo, deps, minutes(65));
    expect(fourth?.outcome).toBe('recovered');
    expect(repo.state.watch.state).toBe('ok');
    expect(deps.notify.mock.calls[2][1]).toBe('recovered');

    const fifth = await step(repo, deps, minutes(70));
    expect(fifth?.outcome).toBe('ok');
    expect(deps.notify).toHaveBeenCalledTimes(3);
    expect(repo.state.watch.nextRunAt).toBe(minutes(75).toISOString());
  });

  it('runs observe tools as the owner in the tenant scope', async () => {
    const repo = fakeRepo(watchView());
    const seen: unknown[] = [];
    const tool = metricTool(() => {
      seen.push(getCurrentPrincipal(), getCurrentTenantId());
      return metrics(9);
    });
    await step(repo, makeDeps(repo, [tool]), NOW);
    expect(seen).toEqual([principal, 't1']);
  });

  it('skipped below minSample', async () => {
    const repo = fakeRepo(watchView({ state: 'alerting', lastAlertAt: NOW.toISOString(), consecutiveErrors: 2 }));
    const deps = makeDeps(repo, [metricTool(metrics(9, 50))]);
    const run = await step(repo, deps, minutes(5));
    expect(run?.outcome).toBe('skipped');
    expect(repo.state.watch.state).toBe('alerting');
    expect(repo.state.watch.consecutiveErrors).toBe(0);
    expect(deps.notify).not.toHaveBeenCalled();
  });

  it('null rule is skipped', async () => {
    const repo = fakeRepo(watchView({ spec: spec({ judge: { tier: 'A', rule: { cmp: '<', left: { path: 'm.total.missing' }, right: { num: 5 } } } }) as any }));
    const deps = makeDeps(repo, [metricTool(metrics(1))]);
    const run = await step(repo, deps, NOW);
    expect(run?.outcome).toBe('skipped');
    expect(repo.state.watch.state).toBe('ok');
    expect(deps.notify).not.toHaveBeenCalled();
  });

  it('third consecutive tool error sets error and notifies once', async () => {
    const repo = fakeRepo(watchView());
    let fail = true;
    const tool = metricTool(() => {
      if (fail) throw new ToolAccessError('upstream down');
      return metrics(9);
    });
    const deps = makeDeps(repo, [tool]);

    for (let i = 1; i <= 2; i++) {
      const run = await step(repo, deps, minutes(5 * i));
      expect(run?.outcome).toBe('error');
      expect(run?.error).toBe('m (query_metric): upstream down');
      expect(repo.state.watch.consecutiveErrors).toBe(i);
      expect(repo.state.watch.state).toBe('ok');
    }
    expect(deps.notify).not.toHaveBeenCalled();

    await step(repo, deps, minutes(15));
    expect(repo.state.watch.state).toBe('error');
    expect(repo.state.watch.consecutiveErrors).toBe(3);
    expect(deps.notify).toHaveBeenCalledTimes(1);
    expect(deps.notify.mock.calls[0][1]).toBe('error');

    await step(repo, deps, minutes(20));
    expect(repo.state.watch.consecutiveErrors).toBe(4);
    expect(deps.notify).toHaveBeenCalledTimes(1);

    fail = false;
    const ok = await step(repo, deps, minutes(25));
    expect(ok?.outcome).toBe('ok');
    expect(repo.state.watch.state).toBe('ok');
    expect(repo.state.watch.consecutiveErrors).toBe(0);
  });

  it('recovers after an error streak that started while alerting', async () => {
    const repo = fakeRepo(watchView());
    let mode: 'low' | 'fail' | 'high' = 'low';
    const tool = metricTool(() => {
      if (mode === 'fail') throw new Error('down');
      return metrics(mode === 'low' ? 1 : 9);
    });
    const deps = makeDeps(repo, [tool]);
    await step(repo, deps, NOW);
    expect(repo.state.watch.state).toBe('alerting');
    mode = 'fail';
    for (let i = 1; i <= 3; i++) await step(repo, deps, minutes(5 * i));
    expect(repo.state.watch.state).toBe('error');
    expect(deps.notify.mock.calls.map((c) => c[1])).toEqual(['alert', 'error']);
    mode = 'high';
    const run = await step(repo, deps, minutes(20));
    expect(run?.outcome).toBe('recovered');
    expect(repo.state.watch.state).toBe('ok');
    expect(deps.notify.mock.calls.map((c) => c[1])).toEqual(['alert', 'error', 'recovered']);
  });

  it('leaving error while still alerting respects the cooldown', async () => {
    const repo = fakeRepo(watchView());
    let fail = false;
    const tool = metricTool(() => {
      if (fail) throw new Error('down');
      return metrics(1);
    });
    const deps = makeDeps(repo, [tool]);
    await step(repo, deps, NOW);
    fail = true;
    for (let i = 1; i <= 3; i++) await step(repo, deps, minutes(5 * i));
    fail = false;
    const quiet = await step(repo, deps, minutes(20));
    expect(quiet?.outcome).toBe('alert');
    expect(repo.state.watch.state).toBe('alerting');
    expect(deps.notify.mock.calls.map((c) => c[1])).toEqual(['alert', 'error']);
    expect(repo.state.watch.lastAlertAt).toBe(NOW.toISOString());

    repo.state.watch = { ...repo.state.watch, state: 'error', consecutiveErrors: 3 };
    await step(repo, deps, minutes(60));
    expect(deps.notify.mock.calls.map((c) => c[1])).toEqual(['alert', 'error', 'reminder']);
  });

  it('skips notifying when the user paused the watch during the run', async () => {
    const repo = fakeRepo(watchView());
    const deps = makeDeps(repo, [metricTool(metrics(1))]);
    const view = repo.state.watch;
    repo.state.watch = { ...view, state: 'paused', pausedReason: 'Paused by user' };
    const run = await runWatch(view, deps, NOW);
    expect(run?.outcome).toBe('alert');
    expect(deps.notify).not.toHaveBeenCalled();
  });

  it('keeps a user pause and sends no admin email when the owner lost access mid-run', async () => {
    const repo = fakeRepo(watchView());
    const deps = makeDeps(repo, []);
    const view = repo.state.watch;
    repo.state.watch = { ...view, state: 'paused', pausedReason: 'Paused by user' };
    const run = await runWatch(view, deps, NOW);
    expect(run?.outcome).toBe('paused');
    expect(repo.state.watch.pausedReason).toBe('Paused by user');
    expect(deps.notifyAdmins).not.toHaveBeenCalled();
  });

  it('leaving error with a true rule sends the alert', async () => {
    const repo = fakeRepo(watchView({ state: 'error', consecutiveErrors: 5 }));
    const deps = makeDeps(repo, [metricTool(metrics(1))]);
    const run = await step(repo, deps, NOW);
    expect(run?.outcome).toBe('alert');
    expect(repo.state.watch.state).toBe('alerting');
    expect(deps.notify.mock.calls[0][1]).toBe('alert');
  });

  it('tool errors never alert while alerting', async () => {
    const repo = fakeRepo(watchView({ state: 'alerting', lastAlertAt: '2026-11-01T00:00:00.000Z' }));
    const tool = metricTool(() => {
      throw new Error('boom');
    });
    const deps = makeDeps(repo, [tool]);
    const run = await step(repo, deps, NOW);
    expect(run?.outcome).toBe('error');
    expect(repo.state.watch.state).toBe('alerting');
    expect(deps.notify).not.toHaveBeenCalled();
  });

  it('times out a slow observe call', async () => {
    const repo = fakeRepo(watchView());
    const tool = metricTool(() => new Promise(() => {}));
    const deps = makeDeps(repo, [tool], { toolTimeoutMs: 10 });
    const run = await step(repo, deps, NOW);
    expect(run?.outcome).toBe('error');
    expect(run?.error).toMatch(/timed out/);
  });

  it('owner without ANALYTICS pauses and emails admins once', async () => {
    const repo = fakeRepo(watchView());
    const deps = makeDeps(repo, []);
    const run = await step(repo, deps, NOW);
    expect(run?.outcome).toBe('paused');
    expect(repo.state.watch.state).toBe('paused');
    expect(repo.state.watch.pausedReason).toContain('query_metric');
    expect(deps.notifyAdmins).toHaveBeenCalledTimes(1);
    const [subject, body] = deps.notifyAdmins.mock.calls[0] as unknown as [string, string];
    expect(subject).toBe('[Autonnel] Watch paused: Paid drop');
    expect(body).toContain('query_metric');
    expect(deps.notify).not.toHaveBeenCalled();

    await step(repo, deps, minutes(5));
    expect(deps.notifyAdmins).toHaveBeenCalledTimes(1);
  });

  it('pauses when the owner is no longer a member', async () => {
    const repo = fakeRepo(watchView());
    const tool = metricTool(metrics(1));
    const deps = makeDeps(repo, [tool], { principalFor: vi.fn(async () => null) });
    const run = await step(repo, deps, NOW);
    expect(run?.outcome).toBe('paused');
    expect(repo.state.watch.pausedReason).toMatch(/owner/i);
    expect(deps.notifyAdmins).toHaveBeenCalledTimes(1);
    expect(tool.run).not.toHaveBeenCalled();
  });

  it('write tool named in spec is an error', async () => {
    const repo = fakeRepo(watchView({ spec: spec({ observe: [{ id: 'p', tool: 'update_page', args: {} }], judge: { tier: 'A', rule: { cmp: '>', left: { path: 'p.x' }, right: { num: 1 } } } }) as any }));
    const write: AgentTool & { run: ReturnType<typeof vi.fn> } = {
      name: 'update_page',
      description: '',
      inputSchema: {} as any,
      kind: 'write',
      run: vi.fn(),
    };
    const deps = makeDeps(repo, [write]);
    const run = await step(repo, deps, NOW);
    expect(run?.outcome).toBe('error');
    expect(run?.error).toMatch(/read-only/);
    expect(write.run).not.toHaveBeenCalled();
    expect(repo.state.watch.consecutiveErrors).toBe(1);
  });

  it('pauses a schedule with no next run', async () => {
    const repo = fakeRepo(watchView({ spec: spec({ schedule: { cron: '0 0 31 2 *', timezone: 'UTC' } }) as any }));
    const deps = makeDeps(repo, [metricTool(metrics(1))]);
    const run = await step(repo, deps, NOW);
    expect(run?.outcome).toBe('paused');
    expect(repo.state.watch.pausedReason).toBe('Schedule has no next run.');
    expect(run?.error).toBe('Schedule has no next run.');
  });

  it('notifies nothing when the watch was deleted mid-run', async () => {
    const repo = fakeRepo(watchView());
    repo.state.deleted = true;
    const deps = makeDeps(repo, [metricTool(metrics(1))]);
    expect(await step(repo, deps, NOW)).toBeNull();
    expect(deps.notify).not.toHaveBeenCalled();
  });

  it('caps the stored observation at 16 KB', async () => {
    const repo = fakeRepo(watchView());
    const big = { ...metrics(9), blob: 'x'.repeat(40_000) };
    await step(repo, makeDeps(repo, [metricTool(big)]), NOW);
    const stored = repo.runs[0].observation as any;
    expect(stored.truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(stored))).toBeLessThanOrEqual(16 * 1024);
  });

  it('deleted pairing is recorded as a failed channel while others are sent', async () => {
    const repo = fakeRepo(watchView({
      spec: spec({ notify: { channels: [{ type: 'pairing', pairingId: 'gone' }, { type: 'me' }, { type: 'pairing', pairingId: 'ops' }] } }) as any,
    }));
    const send = vi.fn(async () => {});
    const routes = [{ id: 'ops', name: 'Ops', enabled: true, events: [], channel: { type: 'email' as const, recipients: ['ops@example.com'] } }];
    const deps = makeDeps(repo, [metricTool(metrics(1))], {
      notify: (watch, kind, detail) =>
        deliverWatchNotification(watch, kind, detail, { tenantId: 't1', ownerChannel: { type: 'email', address: 'owner@example.com' }, routes, send }),
    });
    const run = await step(repo, deps, NOW);
    expect(run?.outcome).toBe('alert');
    expect(repo.runs[0].notified).toEqual([
      { channel: 'Pairing gone', status: 'failed', error: 'Pairing not found' },
      { channel: 'Me (Email)', status: 'sent' },
      { channel: 'Pairing: Ops', status: 'sent' },
    ]);
    expect(send.mock.calls.map((c: any[]) => c[0].to)).toEqual(['owner@example.com', 'ops@example.com']);
  });

  it('stores only user-facing tool errors', async () => {
    const repo = fakeRepo(watchView());
    const raw = metricTool(() => {
      throw new Error('connect postgres://admin:hunter2@db.internal:5432/prod failed');
    });
    const first = await step(repo, makeDeps(repo, [raw]), NOW);
    expect(first?.error).toBe('m (query_metric): The tool failed.');
    expect(JSON.stringify(repo.runs)).not.toContain('hunter2');

    const facing = metricTool(() => {
      throw new ToolAccessError('Cannot reach redis://cache.internal:6379/0 right now');
    });
    const second = await step(repo, makeDeps(repo, [facing]), minutes(5));
    expect(second?.error).toBe('m (query_metric): Cannot reach cache.internal:6379 right now');
  });

  it('strips urls from notification errors when recording them', async () => {
    const repo = fakeRepo(watchView());
    const deps = makeDeps(repo, [metricTool(metrics(1))], {
      notify: vi.fn(async () => [{ channel: 'Slack', status: 'failed', error: 'POST https://hooks.slack.com/services/T/B/secret failed' }]),
    });
    await step(repo, deps, NOW);
    expect(repo.runs[0].notified).toEqual([{ channel: 'Slack', status: 'failed', error: 'POST hooks.slack.com failed' }]);
  });

  it('pauses when the owner lost the Agent: Watches permission', async () => {
    const repo = fakeRepo(watchView());
    const tool = metricTool(metrics(1));
    const noWatches = { ...principal, permissions: { has: (key: string) => key !== 'AGENT_WATCHES' } };
    const deps = makeDeps(repo, [tool], { principalFor: vi.fn(async () => noWatches) });
    const run = await step(repo, deps, NOW);
    expect(run?.outcome).toBe('paused');
    expect(repo.state.watch.pausedReason).toBe('The owner no longer has the Agent: Watches permission.');
    expect(tool.run).not.toHaveBeenCalled();
    expect(deps.notifyAdmins).toHaveBeenCalledTimes(1);
    await step(repo, deps, minutes(5));
    expect(deps.notifyAdmins).toHaveBeenCalledTimes(1);
  });

  it('a skipped run resets the error streak', async () => {
    const repo = fakeRepo(watchView());
    let mode: 'fail' | 'small' = 'fail';
    const tool = metricTool(() => {
      if (mode === 'fail') throw new ToolAccessError('upstream down');
      return metrics(1, 10);
    });
    const deps = makeDeps(repo, [tool]);
    await step(repo, deps, minutes(5));
    await step(repo, deps, minutes(10));
    mode = 'small';
    expect((await step(repo, deps, minutes(15)))?.outcome).toBe('skipped');
    expect(repo.state.watch.consecutiveErrors).toBe(0);
    mode = 'fail';
    await step(repo, deps, minutes(20));
    expect(repo.state.watch.consecutiveErrors).toBe(1);
    expect(repo.state.watch.state).toBe('ok');
    expect(deps.notify).not.toHaveBeenCalled();
  });
});

describe('runWatch tiers B and C', () => {
  const hourly = { cron: '0 * * * *', timezone: 'UTC' };
  const bSpec = (over: Record<string, any> = {}) =>
    spec({
      schedule: hourly,
      observe: [
        { id: 'm', tool: 'query_metric', args: { startDate: '$today-1', endDate: '$today-1' } },
        { id: 'h', tool: 'get_system_health', args: {} },
      ],
      judge: { tier: 'B', question: 'Did paid orders look odd?', observeIds: ['m'], minSample: { path: 'm.total.lp1', min: 100 } },
      ...over,
    });
  const cSpec = (over: Record<string, any> = {}) =>
    spec({ schedule: { cron: '0 */6 * * *', timezone: 'UTC' }, observe: [], judge: { tier: 'C', task: 'Check the checkout works' }, ...over });

  const healthTool = (): AgentTool & { run: ReturnType<typeof vi.fn> } => ({
    name: 'get_system_health',
    description: '',
    inputSchema: {} as any,
    kind: 'read',
    run: vi.fn(async () => ({ issues: [] })),
  });
  const writeTool: AgentTool = { name: 'update_page', description: '', inputSchema: {} as any, kind: 'write', run: vi.fn() };

  const fakeLlm = (judge: (input: any) => any, explanation: string | null = null) => ({
    judge: vi.fn(async (input: any) => judge(input)),
    explain: vi.fn(async () => explanation),
  });

  it("C judges and explains with the watch owner's memory as context", async () => {
    const repo = fakeRepo(watchView({ spec: cSpec({ notify: { channels: [{ type: 'me' }], explain: true } }) as any }));
    const llm = fakeLlm(() => ({ kind: 'verdict', alert: true, reason: 'Broken.' }), 'Because.');
    const context = { system: 'OWNER CONTEXT', notes: 'WATCH NOTES' };
    const memory = vi.fn(async (_watch: { id: string; ownerId: string }) => context);
    const deps = makeDeps(repo, [healthTool()], { llm, memory });
    await step(repo, deps, NOW);
    expect(memory).toHaveBeenCalledTimes(1);
    expect(memory.mock.calls[0]![0]).toMatchObject({ id: repo.state.watch.id, ownerId: repo.state.watch.ownerId });
    expect(llm.judge.mock.calls[0][0].context).toEqual(context);
    expect((llm.explain.mock.calls[0] as any[])[0].context).toEqual(context);
  });

  it('B true alerts with the verdict in values and judges only observeIds data', async () => {
    const repo = fakeRepo(watchView({ spec: bSpec() as any }));
    const health = healthTool();
    const llm = fakeLlm(() => ({ kind: 'verdict', alert: true, reason: 'Paid is far below normal.' }));
    const deps = makeDeps(repo, [metricTool(metrics(2)), health], { llm });

    const run = await step(repo, deps, NOW);
    expect(run?.outcome).toBe('alert');
    expect(health.run).toHaveBeenCalledTimes(1);
    const input = llm.judge.mock.calls[0][0];
    expect(input).toEqual({ tier: 'B', question: 'Did paid orders look odd?', data: { m: metrics(2) } });
    expect(repo.runs[0].values).toEqual({ verdict: true, reason: 'Paid is far below normal.' });
    expect(repo.state.watch.state).toBe('alerting');
    expect(deps.notify.mock.calls[0][1]).toBe('alert');
    expect((deps.notify.mock.calls[0][2] as any).reading).toBe('Asks: Did paid orders look odd?');
    expect(llm.explain).not.toHaveBeenCalled();

    const quiet = await step(repo, deps, minutes(10));
    expect(quiet?.outcome).toBe('alert');
    expect(deps.notify).toHaveBeenCalledTimes(1);
    const reminder = await step(repo, deps, minutes(60));
    expect(reminder?.outcome).toBe('alert');
    expect(deps.notify.mock.calls[1][1]).toBe('reminder');

    llm.judge.mockImplementation(async () => ({ kind: 'verdict', alert: false, reason: 'Back to normal.' }));
    const recovered = await step(repo, deps, minutes(65));
    expect(recovered?.outcome).toBe('recovered');
    expect(deps.notify.mock.calls[2][1]).toBe('recovered');
  });

  it('redacts links, domains and emails from the stored reason and the explanation', async () => {
    const s = bSpec();
    const repo = fakeRepo(watchView({ spec: { ...s, notify: { ...s.notify, explain: true } } as any }));
    const llm = fakeLlm(
      () => ({ kind: 'verdict', alert: true, reason: 'See https://evil.example/p?q=1 or mail jane.doe@shop.com' }),
      'Open evil.example/x now, contact buyer@gmail.com',
    );
    const deps = makeDeps(repo, [metricTool(metrics(2)), healthTool()], { llm });
    await step(repo, deps, NOW);
    expect(repo.runs[0].values).toEqual({ verdict: true, reason: 'See [link] or mail [email]' });
    const detail = deps.notify.mock.calls[0][2] as any;
    expect(detail.explanation).toBe('Open [link] now, contact [email]');
    expect(detail.values.reason).toBe('See [link] or mail [email]');
  });

  it('B applies minSample before calling the model', async () => {
    const repo = fakeRepo(watchView({ spec: bSpec() as any }));
    const llm = fakeLlm(() => ({ kind: 'verdict', alert: true, reason: 'x' }));
    const deps = makeDeps(repo, [metricTool(metrics(2, 10)), healthTool()], { llm });
    expect((await step(repo, deps, NOW))?.outcome).toBe('skipped');
    expect(llm.judge).not.toHaveBeenCalled();
  });

  it('B null verdict is skipped and resets an error streak without alerting', async () => {
    const repo = fakeRepo(watchView({ spec: bSpec() as any, consecutiveErrors: 2 }));
    const llm = fakeLlm(() => ({ kind: 'verdict', alert: null, reason: 'Cannot tell.' }));
    const deps = makeDeps(repo, [metricTool(metrics(2)), healthTool()], { llm });
    const run = await step(repo, deps, NOW);
    expect(run?.outcome).toBe('skipped');
    expect(repo.runs[0].values).toEqual({ verdict: null, reason: 'Cannot tell.' });
    expect(repo.state.watch.consecutiveErrors).toBe(0);
    expect(deps.notify).not.toHaveBeenCalled();
  });

  it('over budget is skipped with the allowance error and one notice call', async () => {
    const repo = fakeRepo(watchView({ spec: bSpec() as any, state: 'alerting', lastAlertAt: minutes(-120).toISOString() }));
    const llm = fakeLlm(() => ({ kind: 'over-budget' }));
    const notifyBudgetExhausted = vi.fn(async () => {});
    const deps = makeDeps(repo, [metricTool(metrics(2)), healthTool()], { llm, notifyBudgetExhausted });
    const run = await step(repo, deps, NOW);
    expect(run?.outcome).toBe('skipped');
    expect(run?.error).toBe('Daily AI allowance used up.');
    expect(notifyBudgetExhausted).toHaveBeenCalledTimes(1);
    expect(repo.state.watch.state).toBe('alerting');
    expect(deps.notify).not.toHaveBeenCalled();
  });

  it('a tick after the allowance ran out skips B and C but still runs tier A', async () => {
    const llm = fakeLlm(() => ({ kind: 'over-budget' }));
    const notifyBudgetExhausted = vi.fn(async () => {});
    const outcomes: Array<string | undefined> = [];
    for (const s of [bSpec(), spec(), cSpec()]) {
      const repo = fakeRepo(watchView({ spec: s as any }));
      const deps = makeDeps(repo, [metricTool(metrics(2)), healthTool()], { llm, notifyBudgetExhausted });
      outcomes.push((await step(repo, deps, NOW))?.outcome);
    }
    expect(outcomes).toEqual(['skipped', 'alert', 'skipped']);
    expect(llm.judge).toHaveBeenCalledTimes(2);
    expect(notifyBudgetExhausted).toHaveBeenCalledTimes(2);
  });

  it('a failing budget notice does not fail the run', async () => {
    const repo = fakeRepo(watchView({ spec: bSpec() as any }));
    const deps = makeDeps(repo, [metricTool(metrics(2)), healthTool()], {
      llm: fakeLlm(() => ({ kind: 'over-budget' })),
      notifyBudgetExhausted: vi.fn(async () => { throw new Error('mail down'); }),
    });
    expect((await step(repo, deps, NOW))?.outcome).toBe('skipped');
  });

  it('no model is an error that counts toward the streak', async () => {
    const repo = fakeRepo(watchView({ spec: bSpec() as any }));
    const deps = makeDeps(repo, [metricTool(metrics(2)), healthTool()], { llm: fakeLlm(() => ({ kind: 'no-model' })) });
    for (let i = 0; i < 3; i++) {
      const run = await step(repo, deps, minutes(i * 60));
      expect(run?.outcome).toBe('error');
      expect(run?.error).toBe('No AI model is configured for the assistant.');
    }
    expect(repo.state.watch.state).toBe('error');
    expect(deps.notify).toHaveBeenCalledTimes(1);
    expect(deps.notify.mock.calls[0][1]).toBe('error');
  });

  it('a watch without the llm port behaves as no model', async () => {
    const repo = fakeRepo(watchView({ spec: bSpec() as any }));
    const deps = makeDeps(repo, [metricTool(metrics(2)), healthTool()]);
    const run = await step(repo, deps, NOW);
    expect(run?.outcome).toBe('error');
    expect(run?.error).toBe('No AI model is configured for the assistant.');
  });

  it('a failed judge is an error with its message', async () => {
    const repo = fakeRepo(watchView({ spec: bSpec() as any }));
    const deps = makeDeps(repo, [metricTool(metrics(2)), healthTool()], { llm: fakeLlm(() => ({ kind: 'failed', error: 'The AI model call failed.' })) });
    const run = await step(repo, deps, NOW);
    expect(run?.outcome).toBe('error');
    expect(run?.error).toBe('The AI model call failed.');
    expect(repo.state.watch.consecutiveErrors).toBe(1);
  });

  it('C passes observe data and only read tools, scoped to the owner', async () => {
    const repo = fakeRepo(watchView({ spec: cSpec() as any }));
    let seen: { tenantId: string; principal: unknown } | null = null;
    const metric = metricTool(() => {
      seen = { tenantId: getCurrentTenantId(), principal: getCurrentPrincipal() };
      return metrics(2);
    });
    const llm = fakeLlm(async (input: any) => {
      await input.tools.find((t: AgentTool) => t.name === 'query_metric').run({});
      return { kind: 'verdict', alert: false, reason: 'Checkout works.' };
    });
    const deps = makeDeps(repo, [metric, healthTool(), writeTool], { llm });
    const run = await step(repo, deps, NOW);
    expect(run?.outcome).toBe('ok');
    const input = llm.judge.mock.calls[0][0];
    expect(input.tier).toBe('C');
    expect(input.task).toBe('Check the checkout works');
    expect(input.data).toEqual({});
    expect(input.tools.map((t: AgentTool) => t.name)).toEqual(['query_metric', 'get_system_health']);
    expect(input.tools.every((t: AgentTool) => t.kind === 'read')).toBe(true);
    expect(seen).toEqual({ tenantId: 't1', principal });
    expect(repo.runs[0].values).toEqual({ verdict: false, reason: 'Checkout works.' });
  });

  it('C with observe steps passes their data', async () => {
    const repo = fakeRepo(watchView({ spec: cSpec({ observe: [{ id: 'h', tool: 'get_system_health', args: {} }] }) as any }));
    const llm = fakeLlm(() => ({ kind: 'verdict', alert: true, reason: 'Broken.' }));
    const deps = makeDeps(repo, [healthTool()], { llm });
    expect((await step(repo, deps, NOW))?.outcome).toBe('alert');
    expect(llm.judge.mock.calls[0][0].data).toEqual({ h: { issues: [] } });
    expect((deps.notify.mock.calls[0][2] as any).reading).toBe('Investigates: Check the checkout works');
  });

  it('explain text reaches alert and reminder notifications only', async () => {
    const explainSpec = (s: any) => ({ ...s, notify: { ...s.notify, explain: true } });
    const repo = fakeRepo(watchView({ spec: explainSpec(spec()) }));
    let paid = 2;
    const llm = fakeLlm(() => ({ kind: 'verdict', alert: null, reason: null }), 'PayPal errors spiked at 9:00.');
    const deps = makeDeps(repo, [metricTool(() => metrics(paid))], { llm });

    await step(repo, deps, NOW);
    expect(llm.explain).toHaveBeenCalledTimes(1);
    const input = (llm.explain.mock.calls[0] as any[])[0];
    expect(input.watchName).toBe('Paid drop');
    expect(input.reading).toBe('m.total.paid < 5');
    expect(input.values).toEqual({ 'm.total.paid': 2 });
    expect(input.data).toEqual({ m: metrics(2) });
    expect(input.tools.map((t: AgentTool) => t.name)).toEqual(['query_metric']);
    expect((deps.notify.mock.calls[0][2] as any).explanation).toBe('PayPal errors spiked at 9:00.');

    await step(repo, deps, minutes(10));
    expect(llm.explain).toHaveBeenCalledTimes(1);
    await step(repo, deps, minutes(60));
    expect(llm.explain).toHaveBeenCalledTimes(2);
    expect(deps.notify.mock.calls[1][1]).toBe('reminder');
    paid = 9;
    await step(repo, deps, minutes(65));
    expect(deps.notify.mock.calls[2][1]).toBe('recovered');
    expect(llm.explain).toHaveBeenCalledTimes(2);
    expect((deps.notify.mock.calls[2][2] as any).explanation).toBeUndefined();
  });

  it('explain returning null or throwing sends the notification without it', async () => {
    const explainSpec = { ...spec(), notify: { channels: [{ type: 'me' }], explain: true } };
    for (const explain of [vi.fn(async () => null), vi.fn(async () => { throw new Error('boom'); })]) {
      const repo = fakeRepo(watchView({ spec: explainSpec as any }));
      const deps = makeDeps(repo, [metricTool(metrics(2))], { llm: { judge: vi.fn(), explain } as any });
      expect((await step(repo, deps, NOW))?.outcome).toBe('alert');
      expect(deps.notify).toHaveBeenCalledTimes(1);
      expect((deps.notify.mock.calls[0][2] as any).explanation).toBeNull();
    }
  });

  it('explain is not called when the spec does not ask for it', async () => {
    const repo = fakeRepo(watchView());
    const llm = fakeLlm(() => null, 'nope');
    const deps = makeDeps(repo, [metricTool(metrics(2))], { llm });
    await step(repo, deps, NOW);
    expect(llm.explain).not.toHaveBeenCalled();
    expect((deps.notify.mock.calls[0][2] as any).explanation).toBeUndefined();
  });
});

describe('runWatch afterRun hook', () => {
  it('gets the watch as it was claimed and the recorded run, with its notifications', async () => {
    const repo = fakeRepo(watchView({ goalId: 'g1', managedBy: 'agent' }));
    const afterRun = vi.fn(async () => {});
    const deps = makeDeps(repo, [metricTool(metrics(1))], { afterRun });
    const claimed = repo.state.watch;
    const run = await step(repo, deps, NOW);
    expect(afterRun).toHaveBeenCalledTimes(1);
    expect(afterRun).toHaveBeenCalledWith(claimed, run, NOW);
    expect((afterRun.mock.calls[0] as any[])[1].notified).toEqual([{ channel: 'Me', status: 'sent' }]);
    expect(repo.runs).toHaveLength(1);
  });

  it('a failing hook never fails the run', async () => {
    const repo = fakeRepo(watchView({ goalId: 'g1' }));
    const deps = makeDeps(repo, [metricTool(metrics(1))], { afterRun: vi.fn(async () => { throw new Error('db down'); }) });
    const run = await step(repo, deps, NOW);
    expect(run?.outcome).toBe('alert');
    expect(repo.state.watch.state).toBe('alerting');
  });

  it('is not called when no run was recorded', async () => {
    const repo = fakeRepo(watchView({ goalId: 'g1' }));
    repo.state.deleted = true;
    const afterRun = vi.fn(async () => {});
    expect(await step(repo, makeDeps(repo, [metricTool(metrics(1))], { afterRun }), NOW)).toBeNull();
    expect(afterRun).not.toHaveBeenCalled();
  });
});
