import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AgentTool } from '../loop';
import { backtest, backtestSummary, cachedBacktest, clearBacktestCache, judgeAt, BACKTEST_NOTE, EVENT_BACKTEST_MAX, NO_AI_BACKTEST_NOTE, NO_BACKTEST_NOTE, NO_EVENT_HISTORY, NO_FOREACH_BACKTEST_NOTE } from './backtest';
import { validateWatchSpec, type WatchSpec } from './spec';

const NOW = new Date('2026-12-02T10:00:00Z');

const specOf = (over: Record<string, unknown> = {}): WatchSpec => {
  const v = validateWatchSpec({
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
  if (!v.ok) throw new Error(v.errors.join('; '));
  return v.spec;
};

const tool = (name: string, run: (args: any) => unknown): AgentTool & { run: ReturnType<typeof vi.fn> } => ({
  name,
  description: '',
  inputSchema: {} as any,
  kind: 'read',
  run: vi.fn(async (args: unknown) => run(args)),
});

describe('backtest', () => {
  it('caches identical calls and reports alert days (the day the watch would have run)', async () => {
    const low = new Set(['2026-11-04', '2026-11-20']);
    const metric = tool('query_metric', (args) => ({ total: { paid: low.has(args.startDate) ? 1 : 9, lp1: 500 } }));
    const health = tool('get_payment_health', () => ({ ok: true }));
    const spec = specOf({
      observe: [
        { id: 'm', tool: 'query_metric', args: { startDate: '$today-1', endDate: '$today-1' } },
        { id: 'p', tool: 'get_payment_health', args: { startDate: '2026-01-01' } },
      ],
    });
    const result = await backtest(spec, [metric, health], NOW, 'UTC');
    expect(result).toMatchObject({ supported: true, partial: false, note: BACKTEST_NOTE, evaluations: 30, skipped: 0 });
    expect(result.alerts).toEqual(['2026-11-05', '2026-11-21']);
    expect(health.run).toHaveBeenCalledTimes(1);
    expect(metric.run).toHaveBeenCalledTimes(30);
    const dates = metric.run.mock.calls.map((c) => (c[0] as any).startDate).sort();
    expect(dates[0]).toBe('2026-11-02');
    expect(dates.at(-1)).toBe('2026-12-01');
  });

  it('resolves macros in the watch timezone', async () => {
    const metric = tool('query_metric', () => ({ total: { paid: 9, lp1: 500 } }));
    const spec = specOf({ schedule: { cron: '0 9 * * *', timezone: 'Asia/Shanghai' } });
    const result = await backtest(spec, [metric], new Date('2026-12-02T20:00:00Z'), 'Asia/Shanghai');
    // Local time is 2026-12-03 04:00, so today's 09:00 run has not happened yet.
    expect(result.evaluations).toBe(29);
    const dates = metric.run.mock.calls.map((c) => (c[0] as any).startDate).sort();
    expect(dates[0]).toBe('2026-11-03');
    expect(dates.at(-1)).toBe('2026-12-01');
  });

  it('evaluates $today at the first scheduled run of each day, including today', async () => {
    const metric = tool('query_metric', (args) => ({ total: { paid: args.startDate === '2026-12-02' ? 1 : 9, lp1: 500 } }));
    const spec = specOf({ observe: [{ id: 'm', tool: 'query_metric', args: { startDate: '$today', endDate: '$today' } }] });
    const result = await backtest(spec, [metric], NOW, 'UTC');
    expect(result.evaluations).toBe(30);
    expect(result.alerts).toEqual(['2026-12-02']);
    const dates = metric.run.mock.calls.map((c) => (c[0] as any).startDate).sort();
    expect(dates[0]).toBe('2026-11-03');
    expect(dates.at(-1)).toBe('2026-12-02');
  });

  it('skips days without a run and runs later than now', async () => {
    const metric = tool('query_metric', () => ({ total: { paid: 1, lp1: 500 } }));
    const weekly = await backtest(specOf({ schedule: { cron: '0 9 * * 1', timezone: 'UTC' } }), [metric], NOW, 'UTC');
    expect(weekly.evaluations).toBe(4);
    expect(weekly.alerts).toEqual(['2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30']);
    const later = await backtest(specOf({ schedule: { cron: '0 11 * * *', timezone: 'UTC' } }), [metric], NOW, 'UTC');
    expect(later.evaluations).toBe(29);
    expect(later.alerts.at(-1)).toBe('2026-12-01');
  });

  it('counts days below minSample as skipped and failed calls as errors', async () => {
    let n = 0;
    const metric = tool('query_metric', () => {
      n += 1;
      if (n === 1) throw new Error('boom');
      return { total: { paid: 1, lp1: n % 2 === 0 ? 10 : 500 } };
    });
    const result = await backtest(specOf(), [metric], NOW, 'UTC');
    expect(result.evaluations).toBe(30);
    expect(result.errors).toBe(1);
    expect(result.skipped + result.errors + result.alerts.length).toBe(30);
    expect(result.skipped).toBeGreaterThan(1);
  });

  it('never backtests an AI-judged watch', async () => {
    const metric = tool('query_metric', () => ({ total: { paid: 1, lp1: 500 } }));
    const b = specOf({ schedule: { cron: '0 9 * * *', timezone: 'UTC' }, judge: { tier: 'B', question: 'Is paid low?', observeIds: ['m'], minSample: { path: 'm.total.lp1', min: 100 } } });
    const c = specOf({ observe: [], judge: { tier: 'C', task: 'Check checkout.' } });
    for (const spec of [b, c]) {
      expect(await backtest(spec, [metric], NOW, 'UTC')).toEqual({ supported: false, partial: false, note: NO_AI_BACKTEST_NOTE, evaluations: 0, alerts: [], skipped: 0, errors: 0 });
      await expect(judgeAt(spec, new Map([['query_metric', metric]]), NOW)).rejects.toThrow(/AI/);
    }
    expect(NO_AI_BACKTEST_NOTE).toBe('No backtest: this watch is judged by AI.');
    expect(metric.run).not.toHaveBeenCalled();
  });

  it('backtest unsupported for get_system_health', async () => {
    const sys = tool('get_system_health', () => ({}));
    const spec = specOf({
      observe: [{ id: 's', tool: 'get_system_health', args: {} }],
      judge: { tier: 'A', rule: { cmp: '>', left: { count: 's.failures' }, right: { num: 0 } } },
    });
    const result = await backtest(spec, [sys], NOW, 'UTC');
    expect(result).toEqual({ supported: false, partial: false, note: NO_BACKTEST_NOTE, evaluations: 0, alerts: [], skipped: 0, errors: 0 });
    expect(BACKTEST_NOTE).toBe('Evaluated at the first scheduled run of each of the last 30 days.');
    expect(sys.run).not.toHaveBeenCalled();
  });

  it('is unsupported when no arg uses a date macro', async () => {
    const metric = tool('query_metric', () => ({ total: { paid: 1, lp1: 500 } }));
    const spec = specOf({ observe: [{ id: 'm', tool: 'query_metric', args: { startDate: '2026-11-01' } }] });
    const result = await backtest(spec, [metric], NOW, 'UTC');
    expect(result.supported).toBe(false);
    expect(metric.run).not.toHaveBeenCalled();
  });

  it('stops at the time budget and says the result is partial', async () => {
    let t = 0;
    const metric = tool('query_metric', () => {
      t += 1000;
      return { total: { paid: 1, lp1: 500 } };
    });
    const result = await backtest(specOf(), [metric], NOW, 'UTC', { budgetMs: 10_000, clock: () => t });
    expect(result.supported).toBe(true);
    expect(result.partial).toBe(true);
    expect(result.evaluations).toBeLessThan(30);
    expect(result.note).toContain(BACKTEST_NOTE);
    expect(result.note).toContain(`only ${result.evaluations} of 30 runs`);
  });

  it('runs at most 4 calls at once', async () => {
    let active = 0;
    let peak = 0;
    const metric: AgentTool = {
      name: 'query_metric',
      description: '',
      inputSchema: {} as any,
      kind: 'read',
      run: async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 1));
        active -= 1;
        return { total: { paid: 9, lp1: 500 } };
      },
    };
    await backtest(specOf(), [metric], NOW, 'UTC');
    expect(peak).toBeLessThanOrEqual(4);
    expect(peak).toBeGreaterThan(1);
  });
});

describe('cachedBacktest', () => {
  beforeEach(() => clearBacktestCache());

  it('reuses a complete result for the same scope and spec', async () => {
    const metric = tool('query_metric', () => ({ total: { paid: 9, lp1: 500 } }));
    const first = await cachedBacktest('t1:u1', specOf(), [metric], NOW);
    const calls = metric.run.mock.calls.length;
    const second = await cachedBacktest('t1:u1', specOf(), [metric], NOW);
    expect(metric.run.mock.calls.length).toBe(calls);
    expect(second).toEqual(first);
  });

  it('misses the cache for another user', async () => {
    const metric = tool('query_metric', () => ({ total: { paid: 9, lp1: 500 } }));
    await cachedBacktest('t1:u1', specOf(), [metric], NOW);
    const calls = metric.run.mock.calls.length;
    await cachedBacktest('t1:u2', specOf(), [metric], NOW);
    expect(metric.run.mock.calls.length).toBe(calls * 2);
  });

  it('does not reuse a partial result', async () => {
    let t = 0;
    const metric = tool('query_metric', () => {
      t += 1000;
      return { total: { paid: 9, lp1: 500 } };
    });
    const clock = () => t;
    const first = await cachedBacktest('t1:u1', specOf(), [metric], NOW, { budgetMs: 5_000, clock });
    expect(first.partial).toBe(true);
    const calls = metric.run.mock.calls.length;
    await cachedBacktest('t1:u1', specOf(), [metric], NOW, { budgetMs: 5_000, clock });
    expect(metric.run.mock.calls.length).toBeGreaterThan(calls);
  });

  it('does not reuse a result with tool errors', async () => {
    let n = 0;
    const metric = tool('query_metric', () => {
      n += 1;
      if (n === 1) throw new Error('boom');
      return { total: { paid: 9, lp1: 500 } };
    });
    const first = await cachedBacktest('t1:u1', specOf(), [metric], NOW);
    expect(first.errors).toBe(1);
    const calls = metric.run.mock.calls.length;
    await cachedBacktest('t1:u1', specOf(), [metric], NOW);
    expect(metric.run.mock.calls.length).toBe(calls + 30);
  });
});

describe('event backtest', () => {
  const PAGES = { has: () => true };
  const eventSpec = (over: Record<string, unknown> = {}): WatchSpec => {
    const v = validateWatchSpec(
      {
        trigger: { events: { actions: ['page.deleted', 'page.unpublished'], timezone: 'Asia/Shanghai' } },
        observe: [],
        judge: { tier: 'A', rule: { cmp: '>', left: { path: 'event.context.pages.0.visits3d' }, right: { num: 0 } } },
        notify: { channels: [{ type: 'me' }] },
        cooldownMinutes: 60,
        ...over,
      },
      { permissions: PAGES },
    );
    if (!v.ok) throw new Error(v.errors.join('; '));
    return v.spec;
  };
  const entry = (seq: number, occurredAt: string, visits3d: number, entityId = `p${seq}`) => ({
    id: `a${seq}`,
    seq: String(seq),
    occurredAt,
    actorKind: 'session',
    actorUserId: 'u1',
    apiKeyId: null,
    agentActionId: null,
    actorLabel: 'Ann',
    ip: '1.2.3.4',
    userAgent: null,
    action: 'page.deleted',
    entityType: 'page',
    entityId,
    entityLabel: `Page ${seq}`,
    summary: 'Deleted page',
    changes: null,
    context: { scoped: true, funnelIds: ['f1'], pages: [{ pageId: entityId, url: `https://shop.example/${entityId}`, funnelId: 'f1', visits3d, adVisits3d: 0 }] },
    requestPath: null,
  }) as any;

  it('replays matching entries from the last 30 days and lists the local times that alert', async () => {
    const history = vi.fn(async () => [entry(12, '2026-11-30T02:30:00.000Z', 40), entry(11, '2026-11-20T10:00:00.000Z', 0), entry(10, '2026-11-10T16:05:00.000Z', 3)]);
    const result = await backtest(eventSpec(), [], NOW, 'Asia/Shanghai', { history });
    expect(history).toHaveBeenCalledWith({
      actions: ['page.deleted', 'page.unpublished'],
      entityType: undefined,
      entityIds: undefined,
      since: new Date('2026-11-02T10:00:00.000Z'),
      limit: EVENT_BACKTEST_MAX,
    });
    expect(result).toMatchObject({ supported: true, partial: false, evaluations: 3, skipped: 0, errors: 0, alerts: ['2026-11-11 00:05', '2026-11-30 10:30'] });
    expect(backtestSummary(result, eventSpec())).toBe(
      'would have alerted 2 times in 3 matching changes (0 skipped: sample too small or missing data; 0 errors): 2026-11-11 00:05, 2026-11-30 10:30',
    );
  });

  it('applies the per-change cooldown and says when there was no history or the cap was hit', async () => {
    const same = [entry(1, '2026-11-20T10:00:00.000Z', 5, 'p1'), entry(2, '2026-11-20T10:30:00.000Z', 5, 'p1'), entry(3, '2026-11-20T11:30:00.000Z', 5, 'p1')];
    const result = await backtest(eventSpec(), [], NOW, 'UTC', { history: async () => same });
    expect(result.alerts).toEqual(['2026-11-20 10:00', '2026-11-20 11:30']);
    expect(backtestSummary(result, eventSpec())).toContain('1 more held back by the per-change cooldown');

    const empty = await backtest(eventSpec(), [], NOW, 'UTC', { history: async () => [] });
    expect(backtestSummary(empty, eventSpec())).toBe(NO_EVENT_HISTORY);

    const many = Array.from({ length: EVENT_BACKTEST_MAX }, (_, i) => entry(i + 1, '2026-11-20T10:00:00.000Z', 0));
    const capped = await backtest(eventSpec(), [], NOW, 'UTC', { history: async () => many });
    expect(backtestSummary(capped, eventSpec())).toContain(`Only the newest ${EVENT_BACKTEST_MAX} matching changes were replayed.`);
  });

  it('resolves $event and date macros at the time of each change', async () => {
    const metric = tool('query_metric', (args) => ({ total: { lp1: args.pageId === 'p7' ? 500 : 0 } }));
    const spec = eventSpec({
      observe: [{ id: 'm', tool: 'query_metric', args: { pageId: '$event.entityId', startDate: '$today-1', endDate: '$today-1' } }],
      judge: { tier: 'A', rule: { cmp: '>', left: { path: 'm.total.lp1' }, right: { num: 100 } }, minSample: { path: 'm.total.lp1', min: 1 } },
    });
    const result = await backtest(spec, [metric], NOW, 'Asia/Shanghai', { history: async () => [entry(7, '2026-11-20T17:00:00.000Z', 0)] });
    expect(metric.run).toHaveBeenCalledWith({ pageId: 'p7', startDate: '2026-11-20', endDate: '2026-11-20' });
    expect(result.alerts).toEqual(['2026-11-21 01:00']);
  });

  it('has no backtest with an observe tool that has no history', async () => {
    const probe = tool('probe_url', () => ({ status: 200 }));
    const spec = eventSpec({
      observe: [{ id: 'p', tool: 'probe_url', args: { url: 'https://shop.example' } }],
      judge: { tier: 'A', rule: { cmp: '!=', left: { path: 'p.status' }, right: { num: 200 } } },
    });
    const history = vi.fn(async () => []);
    expect(await backtest(spec, [probe], NOW, 'UTC', { history })).toMatchObject({ supported: false, note: NO_BACKTEST_NOTE });
    expect(history).not.toHaveBeenCalled();
  });
});

describe('collection backtest', () => {
  it('a forEach watch has no backtest and never reads its tools', async () => {
    const list = tool('list_live_pages', () => ({ pages: [] }));
    const v = validateWatchSpec({
      schedule: { cron: '0 9 * * *', timezone: 'UTC' },
      forEach: { tool: 'list_live_pages', args: {}, key: 'pageId' },
      observe: [],
      judge: { tier: 'A', rule: { cmp: '>', left: { path: 'item.adVisits' }, right: { num: 0 } } },
      notify: { channels: [{ type: 'me' }] },
    });
    if (!v.ok) throw new Error(v.errors.join('; '));
    const result = await backtest(v.spec, [list], NOW, 'UTC');
    expect(result).toMatchObject({ supported: false, note: NO_FOREACH_BACKTEST_NOTE });
    expect(list.run).not.toHaveBeenCalled();
  });
});
