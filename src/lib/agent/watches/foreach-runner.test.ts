import { describe, it, expect, vi, afterEach } from 'vitest';
import { getCurrentPrincipal } from '@/lib/tenant/context';
import { PermissionSet } from '@/modules/shared-kernel/permission-set';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';
import { ToolAccessError, type AgentTool } from '../loop';
import { BUDGET_EXHAUSTED_RUN } from '../budget';
import { runWatch, type WatchRunDeps } from './runner';
import { collectionItems, COVERAGE_RUNS_MAX, FOREACH_CONCURRENCY, FOREACH_LLM_RUNS_PER_HOUR, FOREACH_RUN_BUDGET_MS, notAList } from './foreach-runner';
import { renderWatchMessage } from './notify';
import type { EventIdleWrite, EventRunWrite } from './repository';
import type { WatchKeyView } from './keys';
import type { WatchRunView, WatchView } from './types';

const NOW = new Date('2026-12-03T10:00:00Z');
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v);

const principal = (userId = 'u1') =>
  ({ kind: 'user', userId, tenantId: 't1', permissions: PermissionSet.of(['AGENT_WATCHES', 'PAGES'].map(toFeatureKey)) }) as any;

const collectionSpec = (over: Record<string, any> = {}) => ({
  schedule: { cron: '*/15 * * * *', timezone: 'UTC' },
  forEach: { tool: 'list_live_pages', args: { days: 3 }, key: 'pageId' },
  observe: [{ id: 'p', tool: 'probe_url', args: { url: '$item.url' } }],
  judge: { tier: 'A', rule: { cmp: '!=', left: { path: 'p.status' }, right: { num: 200 } } },
  notify: { channels: [{ type: 'me' }] },
  cooldownMinutes: 60,
  ...over,
});

const watchView = (over: Partial<WatchView> = {}): WatchView => ({
  id: 'w1',
  ownerId: 'u1',
  name: 'Live pages load',
  sentence: 'Check every live page loads',
  spec: collectionSpec() as any,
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

const pad = (n: number) => String(n).padStart(3, '0');
const page = (n: number, over: Record<string, unknown> = {}) => ({
  pageId: `p${pad(n)}`,
  name: `Page ${n}`,
  url: `https://shop.example/p${pad(n)}`,
  funnelId: n % 2 ? 'f1' : 'f2',
  nextStepUrl: null,
  ...over,
});
const pages = (count: number) => Array.from({ length: count }, (_, i) => page(i + 1));

// In-memory store with the claim and key rules of WatchRepository.finishEventRun for collection writes.
function fakeStore(initial: WatchView) {
  const state = { watch: { ...initial } as WatchView, keys: new Map<string, WatchKeyView>() };
  const runs: (WatchRunView & { startedAtDate: Date })[] = [];
  const applyKeys = (w: Partial<EventRunWrite> & { at: Date }) => {
    for (const { key, firstAlertAt } of w.alerted ?? []) {
      state.keys.set(key, { key, state: 'alerting', firstAlertAt: firstAlertAt.toISOString(), lastAlertAt: w.at.toISOString(), lastSeenAt: w.at.toISOString() });
    }
    for (const k of w.checked ?? []) {
      if (!state.keys.has(k)) state.keys.set(k, { key: k, state: 'ok', firstAlertAt: null, lastAlertAt: null, lastSeenAt: w.at.toISOString() });
    }
    for (const k of w.seen ?? []) {
      const row = state.keys.get(k);
      if (row) row.lastSeenAt = w.at.toISOString();
    }
    for (const k of w.recovered ?? []) {
      const row = state.keys.get(k);
      if (row) Object.assign(row, { state: 'ok', lastSeenAt: w.at.toISOString() });
    }
    if (w.present) {
      for (const row of state.keys.values()) {
        if (!w.present.includes(row.key)) {
          if (row.state === 'alerting') row.state = 'ok';
        } else row.lastSeenAt = w.at.toISOString();
      }
    }
    return [...state.keys.values()].filter((r) => r.state === 'alerting').length;
  };
  const holds = (claimedUntil: string | null) => state.watch.lockedUntil === claimedUntil;
  const repo = {
    finishRun: vi.fn(async (watchId: string, patch: Record<string, any>, run: Omit<WatchRunView, 'id' | 'watchId'>, write?: EventRunWrite) => {
      const applied = state.watch.state !== 'paused' && !!write && holds(write.claimedUntil);
      if (applied) {
        const next: Record<string, any> = { ...state.watch, lockedUntil: null };
        for (const [k, v] of Object.entries(patch)) if (v !== undefined) next[k] = iso(v);
        if (write!.foreachState !== undefined) next.foreachState = write!.foreachState;
        state.watch = next as WatchView;
        const alerting = applyKeys(write!);
        if (write!.stateFromKeys) state.watch.state = alerting > 0 ? 'alerting' : 'ok';
      } else if (write && holds(write.claimedUntil)) {
        state.watch = { ...state.watch, lockedUntil: null };
      } else {
        return null;
      }
      const created = { id: `r${runs.length + 1}`, watchId, ...run, startedAtDate: new Date(run.startedAt) };
      runs.push(created);
      return { run: created, applied };
    }),
    finishIdle: vi.fn(async (_id: string, write: EventIdleWrite) => {
      if (state.watch.state === 'paused' || !holds(write.claimedUntil)) return false;
      state.watch = { ...state.watch, lockedUntil: null, nextRunAt: write.nextRunAt.toISOString() };
      return true;
    }),
    runStartsSince: vi.fn(async (_id: string, since: Date) => runs.map((r) => r.startedAtDate).filter((d) => d > since)),
    setRunNotified: vi.fn(async (runId: string, notified: any) => {
      const run = runs.find((r) => r.id === runId);
      if (run) run.notified = notified;
    }),
    lastDecisiveOutcome: vi.fn(async () => null),
  };
  const claim = (now: Date): WatchView => {
    state.watch = { ...state.watch, lockedUntil: new Date(now.getTime() + 600_000).toISOString() };
    return { ...state.watch };
  };
  return { state, runs, repo, claim };
}

const readTool = (name: string, run: (args: any) => unknown): AgentTool => ({ name, description: '', inputSchema: {} as any, kind: 'read', run: vi.fn(async (args: any) => run(args)) });

function setup(opts: { watch?: Partial<WatchView>; list?: () => unknown; status?: (url: string) => number; tools?: AgentTool[]; over?: Partial<WatchRunDeps> } = {}) {
  const store = fakeStore(watchView(opts.watch));
  const collection = { items: pages(3) as unknown[] };
  const list = readTool('list_live_pages', () => (opts.list ? opts.list() : { pages: collection.items }));
  const probe = readTool('probe_url', ({ url }) => ({ url, status: opts.status ? opts.status(url) : 200, failedChecks: 0 }));
  const attempts: Date[] = [];
  const deps = {
    repository: store.repo,
    tenantId: 't1',
    principalFor: vi.fn(async () => principal()),
    toolsFor: vi.fn(async () => opts.tools ?? [list, probe]),
    notify: vi.fn(async () => [{ channel: 'Me', status: 'sent' }]),
    notifyAdmins: vi.fn(async () => {}),
    collections: {
      keys: { get: vi.fn(async (_id: string, keys: string[]) => new Map([...store.state.keys].filter(([k]) => keys.includes(k)))) },
      repository: store.repo,
      attempts: {
        record: vi.fn(async (_id: string, when: Date) => void attempts.push(when)),
        since: vi.fn(async (_id: string, since: Date) => attempts.filter((d) => d > since)),
      },
      notifyOwner: vi.fn(async () => {}),
    },
    ...opts.over,
  } as unknown as WatchRunDeps & { notify: ReturnType<typeof vi.fn>; collections: { notifyOwner: ReturnType<typeof vi.fn> } };
  const run = (now: Date) => runWatch(store.claim(now), deps, now);
  const out = { store, deps, run, list, probe, probed: () => [] as (string | undefined)[], collection, attempts };
  out.probed = () => (out.probe.run as ReturnType<typeof vi.fn>).mock.calls.map(([args]) => (args as { url: string }).url.split('/').pop());
  return out;
}

afterEach(() => vi.restoreAllMocks());

describe('runCollectionWatch', () => {
  it('120 live pages on a 15-minute schedule are all checked within 3 runs, and a newly published page joins without changing the watch', async () => {
    // A probe takes about 0.8 s; two run at once.
    let clock = NOW.getTime();
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    let inFlight = 0;
    let maxInFlight = 0;
    const list = readTool('list_live_pages', () => ({ pages: collection.items }));
    const probe: AgentTool = {
      name: 'probe_url',
      description: '',
      inputSchema: {} as any,
      kind: 'read',
      run: vi.fn(async ({ url }: any) => {
        maxInFlight = Math.max(maxInFlight, ++inFlight);
        await new Promise((r) => setTimeout(r, 1));
        clock += 400;
        inFlight--;
        return { url, status: 200 };
      }),
    };
    const collection = { items: pages(120) as unknown[] };
    const t = setup({ tools: [list, probe] });
    t.probe = probe;
    const runAt = (d: Date) => {
      clock = d.getTime();
      return t.run(d);
    };

    const runs = [await runAt(NOW), await runAt(at(15)), await runAt(at(30))];
    const checked = t.probed();
    expect(maxInFlight).toBe(FOREACH_CONCURRENCY);
    expect(checked).toHaveLength(120);
    expect(new Set(checked).size).toBe(120);
    expect(runs.map((r) => (r?.values as any).checked)).toEqual([50, 50, 20]);
    expect(runs.map((r) => (r?.values as any).rotation.complete)).toEqual([false, false, true]);
    expect(t.store.state.watch.foreachState).toMatchObject({ lastKey: null, total: 120, lastRotationRuns: 3, coverageWarnedAt: null });
    expect(t.deps.collections!.notifyOwner).not.toHaveBeenCalled();

    // Published after the watch was saved; the list tool re-reads it, the spec is untouched.
    const specBefore = JSON.stringify(t.store.state.watch.spec);
    collection.items = [...pages(120), page(121, { pageId: 'p000-new', url: 'https://shop.example/p000-new' })];
    (t.probe.run as ReturnType<typeof vi.fn>).mockClear();
    await runAt(at(45));
    expect(t.probed()).toContain('p000-new');
    expect(JSON.stringify(t.store.state.watch.spec)).toBe(specBefore);
  });

  it('a rotation resumes after the last key even when the list order changes and the last item is gone', async () => {
    const t = setup({ watch: { spec: collectionSpec({ forEach: { tool: 'list_live_pages', args: {}, key: 'pageId', limit: 2 } }) as any } });
    t.collection.items = pages(5).reverse();
    await t.run(NOW);
    expect(t.probed()).toEqual(['p001', 'p002']);
    t.collection.items = pages(5).filter((p) => p.pageId !== 'p002');
    await t.run(at(15));
    expect(t.probed().slice(2)).toEqual(['p003', 'p004']);
    await t.run(at(30));
    expect(t.probed().slice(4)).toEqual(['p005']);
    await t.run(at(45));
    expect(t.probed().slice(5)).toEqual(['p001', 'p003']);
  });

  it('the collection is read as the owner, so a funnel-restricted owner only gets pages in visible funnels', async () => {
    const visibleTo: Record<string, string[]> = { u1: ['f1'] };
    const list = readTool('list_live_pages', () => {
      const p = getCurrentPrincipal();
      return { pages: pages(6).filter((pg) => p && visibleTo[p.userId]?.includes(pg.funnelId)) };
    });
    const probe = readTool('probe_url', ({ url }) => ({ url, status: 200 }));
    const t = setup({ tools: [list, probe] });
    const run = await t.run(NOW);
    expect((run?.values as any).items).toBe(3);
    expect((probe.run as ReturnType<typeof vi.fn>).mock.calls.map(([a]) => (a as any).url.split('/').pop())).toEqual(['p001', 'p003', 'p005']);
  });

  it('alerts per item: newly failing, held back by cooldown, reminder after cooldown, recovery, and a second item alerts on its own', async () => {
    const failing = new Set(['p002']);
    const t = setup({ status: (url) => (failing.has(url.split('/').pop()!) ? 404 : 200) });

    const first = await t.run(NOW);
    expect(first?.outcome).toBe('alert');
    expect(t.deps.notify).toHaveBeenCalledTimes(1);
    let [, kind, detail] = t.deps.notify.mock.calls[0] as any[];
    expect(kind).toBe('alert');
    expect(detail.items.failing.lines).toEqual([{ label: 'Page 2', url: 'https://shop.example/p002' }]);
    const { body, subject } = renderWatchMessage(t.store.state.watch, kind, detail);
    expect(subject).toBe('[Autonnel] Watch alert: Live pages load');
    expect(body).toContain('Newly failing (1):\n  Page 2 (https://shop.example/p002)');
    expect(t.store.state.watch.state).toBe('alerting');
    expect(t.store.state.keys.get('item:p002')?.state).toBe('alerting');

    await t.run(at(15));
    expect(t.deps.notify).toHaveBeenCalledTimes(1);

    failing.add('p003');
    await t.run(at(30));
    expect(t.deps.notify).toHaveBeenCalledTimes(2);
    [, kind, detail] = t.deps.notify.mock.calls[1] as any[];
    expect(kind).toBe('alert');
    expect(detail.items.failing.lines.map((l: any) => l.label)).toEqual(['Page 3']);
    expect(detail.items.still.count).toBe(0);

    await t.run(at(60));
    expect(t.deps.notify).toHaveBeenCalledTimes(3);
    [, kind, detail] = t.deps.notify.mock.calls[2] as any[];
    expect(kind).toBe('reminder');
    expect(detail.items.still.lines.map((l: any) => l.label)).toEqual(['Page 2']);
    expect(t.store.state.keys.get('item:p002')?.firstAlertAt).toBe(NOW.toISOString());

    failing.clear();
    const recovered = await t.run(at(75));
    expect(recovered?.outcome).toBe('recovered');
    [, kind, detail] = t.deps.notify.mock.calls[3] as any[];
    expect(kind).toBe('recovered');
    expect(detail.items.recovered.lines.map((l: any) => l.label)).toEqual(['Page 2', 'Page 3']);
    expect(renderWatchMessage(t.store.state.watch, kind, detail).body).toContain('Recovered (2):');
    expect(t.store.state.watch.state).toBe('ok');
  });

  it('an item that leaves the collection stops alerting without a recovery message', async () => {
    const t = setup({ status: (url) => (url.endsWith('p002') ? 500 : 200) });
    await t.run(NOW);
    expect(t.store.state.watch.state).toBe('alerting');
    t.collection.items = pages(3).filter((p) => p.pageId !== 'p002');
    const run = await t.run(at(15));
    expect(run?.outcome).toBe('ok');
    expect(t.store.state.keys.get('item:p002')?.state).toBe('ok');
    expect(t.store.state.watch.state).toBe('ok');
    expect(t.deps.notify).toHaveBeenCalledTimes(1);
  });

  it('lists at most 20 newly failing items and counts the rest', async () => {
    const t = setup({ status: () => 404 });
    t.collection.items = pages(30);
    await t.run(NOW);
    const [, , detail] = t.deps.notify.mock.calls[0] as any[];
    expect(detail.items.failing.count).toBe(30);
    expect(detail.items.failing.lines).toHaveLength(20);
    expect(renderWatchMessage(t.store.state.watch, 'alert', detail).body).toContain('  and 10 more');
  });

  it('$item macros resolve per item; a missing field skips the step, which observes null and leaves the item undecided', async () => {
    const spec = collectionSpec({
      observe: [{ id: 'n', tool: 'probe_url', args: { url: '$item.nextStepUrl', as: 'visitor' } }],
      judge: { tier: 'A', rule: { cmp: '!=', left: { path: 'n.status' }, right: { num: 200 } } },
    });
    const t = setup({ watch: { spec: spec as any }, status: () => 404 });
    t.collection.items = [page(1, { nextStepUrl: 'https://shop.example/next' }), page(2)];
    const run = await t.run(NOW);
    expect(t.probe.run).toHaveBeenCalledTimes(1);
    expect(t.probe.run).toHaveBeenCalledWith({ url: 'https://shop.example/next', as: 'visitor' });
    expect(run?.values).toMatchObject({ items: 2, checked: 2, alerting: 1 });
    expect((run?.observation as any).items[1]).toMatchObject({ key: 'item:p002', outcome: 'skipped', data: { n: null } });
  });

  it('an alerting item whose $item field disappears stops alerting without a recovery line', async () => {
    const spec = collectionSpec({ observe: [{ id: 'n', tool: 'probe_url', args: { url: '$item.nextStepUrl' } }], judge: { tier: 'A', rule: { cmp: '!=', left: { path: 'n.status' }, right: { num: 200 } } } });
    const t = setup({ watch: { spec: spec as any }, status: () => 404 });
    t.collection.items = [page(1, { nextStepUrl: 'https://shop.example/next' })];
    await t.run(NOW);
    expect(t.store.state.watch.state).toBe('alerting');
    t.collection.items = [page(1)];
    const run = await t.run(at(15));
    expect(run?.outcome).toBe('skipped');
    expect(t.store.state.keys.get('item:p001')?.state).toBe('ok');
    expect(t.store.state.watch.state).toBe('ok');
    expect(t.deps.notify).toHaveBeenCalledTimes(1);
  });

  it('an alerting item the rule cannot decide on present data keeps alerting for one cooldown, then stops', async () => {
    const spec = collectionSpec({ observe: [{ id: 'p', tool: 'probe_url', args: { url: '$item.url' } }] });
    let status: number | null = 404;
    const t = setup({ watch: { spec: spec as any }, status: () => status as number });
    t.collection.items = [page(1)];
    await t.run(NOW);
    status = null;
    await t.run(at(15));
    expect(t.store.state.keys.get('item:p001')?.state).toBe('alerting');
    await t.run(at(60));
    expect(t.store.state.keys.get('item:p001')?.state).toBe('ok');
    expect(t.store.state.watch.state).toBe('ok');
    expect(t.deps.notify).toHaveBeenCalledTimes(1);
  });

  it('a run that judged no item keeps the error streak', async () => {
    const llm = { judge: vi.fn(async () => ({ kind: 'over-budget' })), explain: vi.fn() };
    const spec = collectionSpec({ schedule: { cron: '0 * * * *', timezone: 'UTC' }, judge: { tier: 'B', question: 'Broken?', observeIds: ['p'] } });
    const t = setup({ watch: { spec: spec as any, consecutiveErrors: 2 }, over: { llm: llm as any, notifyBudgetExhausted: vi.fn(async () => {}) } });
    await t.run(NOW);
    expect(t.store.state.watch.consecutiveErrors).toBe(2);
  });

  it('a rule may read the item alone (no observe steps)', async () => {
    const spec = collectionSpec({ observe: [], judge: { tier: 'A', rule: { cmp: '>', left: { path: 'item.adVisits' }, right: { num: 0 } } } });
    const t = setup({ watch: { spec: spec as any } });
    t.collection.items = [page(1, { adVisits: 3 }), page(2, { adVisits: 0 })];
    const run = await t.run(NOW);
    expect(run?.values).toMatchObject({ alerting: 1, checked: 2 });
  });

  it('stops taking items at the run budget and resumes after the last one checked', async () => {
    let clock = NOW.getTime();
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const t = setup({
      status: () => {
        clock += 10_000;
        return 200;
      },
    });
    t.collection.items = pages(40);
    const run = await t.run(NOW);
    const checked = (run?.values as any).checked;
    expect(checked).toBeGreaterThan(0);
    expect(checked).toBeLessThan(40);
    expect((run?.values as any).notReached).toBe(40 - checked);
    expect(t.store.state.watch.foreachState?.lastKey).toBe(`item:p${pad(checked)}`);
    expect(clock - NOW.getTime()).toBeLessThan(FOREACH_RUN_BUDGET_MS + 5 * 10_000 + 1);

    clock = at(15).getTime();
    await t.run(at(15));
    expect(t.probed()[checked]).toBe(`p${pad(checked + 1)}`);
  });

  it('a spent AI allowance stops the run and keeps the rotation progress made', async () => {
    let calls = 0;
    const llm = {
      judge: vi.fn(async () => (++calls > 5 ? { kind: 'over-budget' } : { kind: 'result', alert: false, reason: 'fine' })),
      explain: vi.fn(),
    };
    const spec = collectionSpec({ schedule: { cron: '0 * * * *', timezone: 'UTC' }, judge: { tier: 'B', question: 'Does the page look broken?', observeIds: ['p'] } });
    const notifyBudgetExhausted = vi.fn(async () => {});
    const t = setup({ watch: { spec: spec as any }, over: { llm: llm as any, notifyBudgetExhausted } });
    t.collection.items = pages(30);
    const run = await t.run(NOW);
    expect(run?.error).toBe(BUDGET_EXHAUSTED_RUN);
    expect(notifyBudgetExhausted).toHaveBeenCalled();
    const lastKey = t.store.state.watch.foreachState!.lastKey!;
    expect(lastKey >= 'item:p005').toBe(true);
    expect(lastKey < 'item:p020').toBe(true);
    expect((llm.judge.mock.calls[0] as any[])[0].data.item).toMatchObject({ pageId: 'p001' });

    calls = -100;
    await t.run(at(60));
    const second = (llm.judge.mock.calls.slice(-20) as any[]).map(([input]) => input.data.item.pageId);
    expect(second[0]! > lastKey.slice('item:'.length)).toBe(true);
  });

  it('tiers B and C check at most 20 items per run, each one judged by the AI', async () => {
    const llm = { judge: vi.fn(async () => ({ kind: 'result', alert: false, reason: null })), explain: vi.fn() };
    const spec = collectionSpec({ schedule: { cron: '0 * * * *', timezone: 'UTC' }, judge: { tier: 'B', question: 'Broken?', observeIds: [] } });
    const t = setup({ watch: { spec: spec as any }, over: { llm: llm as any } });
    t.collection.items = pages(45);
    const run = await t.run(NOW);
    expect(llm.judge).toHaveBeenCalledTimes(20);
    expect((run?.values as any).checked).toBe(20);
    expect(Object.keys((llm.judge.mock.calls[0] as any[])[0].data)).toEqual(['item']);
  });

  it(`AI-judged collection runs start at most ${FOREACH_LLM_RUNS_PER_HOUR} times an hour, so a killed run is not retried into the allowance`, async () => {
    const llm = { judge: vi.fn(async () => ({ kind: 'result', alert: false, reason: null })), explain: vi.fn() };
    const spec = collectionSpec({ schedule: { cron: '0 * * * *', timezone: 'UTC' }, judge: { tier: 'C', task: 'Look for broken pages' } });
    const t = setup({ watch: { spec: spec as any }, over: { llm: llm as any } });
    t.attempts.push(at(-30), at(-10));
    expect(await t.run(NOW)).toBeNull();
    expect(llm.judge).not.toHaveBeenCalled();
    expect(t.store.state.watch.nextRunAt).toBe(at(30).toISOString());
    expect(t.store.state.watch.lockedUntil).toBeNull();
  });

  it('warns the owner once when the collection tool cut its list, so dropped items are never silent', async () => {
    const t = setup({ list: () => ({ links: pages(10), count: 10, truncated: true }) });
    await t.run(NOW);
    expect(t.deps.collections!.notifyOwner).toHaveBeenCalledTimes(1);
    const [, subject, body] = t.deps.collections!.notifyOwner.mock.calls[0] as any[];
    expect(subject).toBe('[Autonnel] Watch coverage: Live pages load');
    expect(body).toContain('list_live_pages cut its list at 10 items (truncated), so items past that are never checked');
    expect(body).not.toContain('full pass');
    await t.run(at(15));
    expect(t.deps.collections!.notifyOwner).toHaveBeenCalledTimes(1);
  });

  it('does not warn about a list that was not cut', async () => {
    const t = setup({ list: () => ({ links: pages(10), count: 10, truncated: false }) });
    await t.run(NOW);
    expect(t.deps.collections!.notifyOwner).not.toHaveBeenCalled();
  });

  it('warns the owner once when a full pass needs more than 4 runs', async () => {
    const t = setup();
    t.collection.items = pages(300);
    await t.run(NOW);
    expect(t.deps.collections!.notifyOwner).toHaveBeenCalledTimes(1);
    const [, subject, body] = t.deps.collections!.notifyOwner.mock.calls[0] as any[];
    expect(subject).toBe('[Autonnel] Watch coverage: Live pages load');
    expect(body).toContain('checks 300 items, about 50 per run, so a full pass takes about 6 runs');
    expect(body).not.toContain('—');
    expect(t.store.state.watch.foreachState?.coverageWarnedAt).toBe(NOW.toISOString());
    await t.run(at(15));
    await t.run(at(30));
    expect(t.deps.collections!.notifyOwner).toHaveBeenCalledTimes(1);
    expect(COVERAGE_RUNS_MAX).toBe(4);
  });

  it('a failing collection read counts toward the error streak and keeps keys and rotation', async () => {
    const list = readTool('list_live_pages', () => {
      throw new ToolAccessError('Pages are not available.');
    });
    const t = setup({ tools: [list, readTool('probe_url', () => ({ status: 200 }))], watch: { foreachState: { lastKey: 'item:p001', rotationStartedAt: NOW.toISOString(), rotationRuns: 1, total: 3, lastRotationRuns: null, coverageWarnedAt: null } } });
    const run = await t.run(NOW);
    expect(run?.outcome).toBe('error');
    expect(run?.error).toContain('Pages are not available.');
    expect(t.store.state.watch.consecutiveErrors).toBe(1);
    expect(t.store.state.watch.foreachState?.lastKey).toBe('item:p001');
  });

  it('a list tool that returns no list is an error', async () => {
    const t = setup({ list: () => ({ total: 3 }) });
    const run = await t.run(NOW);
    expect(run?.error).toBe(notAList('list_live_pages'));
  });

  it('one failing item is reported per item; every item failing is a watch error', async () => {
    const probe = readTool('probe_url', ({ url }) => {
      if (url.endsWith('p002') || fail) throw new ToolAccessError('probe failed');
      return { status: 200 };
    });
    let fail = false;
    const t = setup({ tools: [readTool('list_live_pages', () => ({ pages: pages(3) })), probe] });
    const first = await t.run(NOW);
    expect(first?.outcome).toBe('ok');
    expect(first?.values).toMatchObject({ errors: 1, checked: 3 });
    expect(t.store.state.watch.consecutiveErrors).toBe(0);
    fail = true;
    const second = await t.run(at(15));
    expect(second?.outcome).toBe('error');
    expect(t.store.state.watch.consecutiveErrors).toBe(1);
  });

  it('pauses when the owner can no longer use the collection tool', async () => {
    const t = setup({ tools: [readTool('probe_url', () => ({ status: 200 }))] });
    const run = await t.run(NOW);
    expect(run?.outcome).toBe('paused');
    expect(t.store.state.watch.pausedReason).toBe('The owner can no longer use list_live_pages.');
  });

  it('collectionItems shortens very long keys to a stable hashed key that still tells items apart', () => {
    const long = (tail: string) => `p1|https://shop.example/${'x'.repeat(3000)}${tail}`;
    const items = collectionItems([{ k: long('a') }, { k: long('b') }], 'k');
    const a = items.find((i) => i.item.k === long('a'));
    const b = items.find((i) => i.item.k === long('b'));
    expect(a!.key.length).toBeLessThanOrEqual(512);
    expect(b!.key.length).toBeLessThanOrEqual(512);
    expect(a!.key).not.toBe(b!.key);
    expect(collectionItems([{ k: long('a') }], 'k')[0]!.key).toBe(a!.key);
    expect(a!.key.startsWith('item:p1|https://shop.example/x')).toBe(true);
  });

  it('collectionItems drops items without a key and keeps the first of duplicates, sorted by key', () => {
    expect(collectionItems([{ id: 'b' }, { id: 'a', n: 1 }, { id: 'a', n: 2 }, { id: '' }, { other: 1 }, null, 'x', { id: 7 }], 'id')).toEqual([
      { key: 'item:7', item: { id: 7 } },
      { key: 'item:a', item: { id: 'a', n: 1 } },
      { key: 'item:b', item: { id: 'b' } },
    ]);
  });
});

describe('collection of page links', () => {
  it('a link added to a 500-link collection is checked in the very next run, and the rotation still covers every link', async () => {
    const link = (n: number, path = `l${pad(n)}`) => ({ key: `p${pad(n % 97)}|https://shop.example/${path}`, pageName: `Page ${n}`, url: `https://shop.example/${path}` });
    let links = Array.from({ length: 500 }, (_, i) => link(i));
    const list = readTool('list_live_links', () => ({ links, truncated: false }));
    const probe = readTool('probe_url', ({ url }) => ({ url, status: url.endsWith('new-cta') ? 404 : 200 }));
    const spec = collectionSpec({ forEach: { tool: 'list_live_links', args: { limit: 500 }, key: 'key', limit: 50 } });
    const t = setup({ watch: { spec: spec as any }, tools: [list, probe] });
    const probed = () => (probe.run as ReturnType<typeof vi.fn>).mock.calls.map(([a]) => (a as { url: string }).url.split('/').pop()!);

    await t.run(NOW);
    expect(probed()).toHaveLength(50);
    links = [...links, link(250, 'new-cta')];
    const second = await t.run(at(15));
    expect(probed().slice(50)).toContain('new-cta');
    expect(probed().slice(50)).toHaveLength(50);
    expect(second?.outcome).toBe('alert');

    let minute = 30;
    while (t.store.state.watch.foreachState?.lastKey !== null && minute < 15 * 20) {
      await t.run(at(minute));
      minute += 15;
    }
    expect(new Set(probed()).size).toBe(501);
    expect(minute).toBeLessThanOrEqual(15 * 12);
  });

  it('a CTA on any live page edited to a 404 alerts within one run, naming the page and the link', async () => {
    const liveLinks = [
      { key: 'lp1|https://pay.example/co1', pageId: 'lp1', pageName: 'Summer LP', pageUrl: 'https://shop.example/summer', url: 'https://pay.example/co1', kind: 'next_step', source: 'funnel:f1' },
      { key: 'lp1|https://shop.example/gone', pageId: 'lp1', pageName: 'Summer LP', pageUrl: 'https://shop.example/summer', url: 'https://shop.example/gone', kind: 'internal', source: 'Button.href' },
      { key: 'lp2|https://shop.example/terms', pageId: 'lp2', pageName: 'Winter LP', pageUrl: 'https://shop.example/winter', url: 'https://shop.example/terms', kind: 'internal', source: 'Button.href' },
    ];
    const list = readTool('list_live_links', () => ({ days: 3, pages: 2, links: liveLinks, count: 3, truncated: false }));
    const probe = readTool('probe_url', ({ url }) => ({ url, status: url.endsWith('gone') ? 404 : 200, failedChecks: 0 }));
    const spec = collectionSpec({
      forEach: { tool: 'list_live_links', args: { days: 3, minVisits: 1 }, key: 'key' },
      judge: { tier: 'A', rule: { or: [{ cmp: '!=', left: { path: 'p.status' }, right: { num: 200 } }, { cmp: '>', left: { path: 'p.failedChecks' }, right: { num: 0 } }] } },
    });
    const t = setup({ watch: { spec: spec as any }, tools: [list, probe] });
    const run = await t.run(NOW);
    expect(run?.outcome).toBe('alert');
    expect(probe.run).toHaveBeenCalledTimes(3);
    const [, , detail] = t.deps.notify.mock.calls[0] as any[];
    expect(detail.items.failing.lines).toEqual([{ label: 'Summer LP', url: 'https://shop.example/gone' }]);
    expect(renderWatchMessage(t.store.state.watch, 'alert', detail).body).toContain('Newly failing (1):\n  Summer LP (https://shop.example/gone)');
  });

  it('probes every link get_page_links returns and alerts on the 404 within one run', async () => {
    const links = readTool('get_page_links', () => ({
      pageId: 'pg1',
      published: true,
      links: [
        { url: 'https://shop.example/checkout', kind: 'next_step', source: 'funnel:f1' },
        { url: 'https://shop.example/gone', kind: 'internal', source: 'Button.href' },
      ],
    }));
    const probe = readTool('probe_url', ({ url }) => ({ url, status: url.endsWith('gone') ? 404 : 200 }));
    const spec = collectionSpec({ forEach: { tool: 'get_page_links', args: { pageId: 'pg1' }, key: 'url' } });
    const t = setup({ watch: { spec: spec as any }, tools: [links, probe] });
    const run = await t.run(NOW);
    expect(run?.outcome).toBe('alert');
    const [, , detail] = t.deps.notify.mock.calls[0] as any[];
    expect(detail.items.failing.lines).toEqual([{ label: 'https://shop.example/gone', url: 'https://shop.example/gone' }]);
    expect(renderWatchMessage(t.store.state.watch, 'alert', detail).body).toContain('  https://shop.example/gone\n');
  });
});
