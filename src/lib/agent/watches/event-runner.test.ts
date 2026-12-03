import { describe, it, expect, vi } from 'vitest';
import { PermissionSet } from '@/modules/shared-kernel/permission-set';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';
import type { AuditEntryView } from '@/lib/audit/types';
import type { AuditEventQuery } from '@/lib/audit/repository';
import { ToolAccessError, type AgentTool } from '../loop';
import { BUDGET_EXHAUSTED_RUN } from '../budget';
import { runWatch, type WatchRunDeps } from './runner';
import { EVENT_BATCH, EVENT_IDLE_MS, EVENT_LAG_MS, EVENT_RETRY_MS, EVENT_RUN_BUDGET_MS, pausedMissingAction } from './event-runner';
import { EVENT_DISPATCH_DELAY_MS, EVENT_MIN_RUN_GAP_MS } from './event-index';
import { renderWatchMessage } from './notify';
import type { EventIdleWrite, EventRunWrite } from './repository';
import type { WatchKeyView } from './keys';
import type { WatchRunView, WatchView } from './types';

const NOW = new Date('2026-12-02T10:00:00Z');
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v);

const principal = (features = ['AGENT_WATCHES', 'PAGES', 'FUNNELS']) =>
  ({ kind: 'user', userId: 'u1', tenantId: 't1', permissions: PermissionSet.of(features.map(toFeatureKey)) }) as any;

const eventSpec = (over: Record<string, any> = {}) => ({
  trigger: { events: { actions: ['page.unpublished', 'page.deleted'], timezone: 'UTC' } },
  observe: [],
  judge: { tier: 'A', rule: { cmp: '>', left: { path: 'event.context.pages.0.visits3d' }, right: { num: 10 } } },
  notify: { channels: [{ type: 'me' }] },
  cooldownMinutes: 60,
  ...over,
});

const watchView = (over: Partial<WatchView> = {}): WatchView => ({
  id: 'w1',
  ownerId: 'u1',
  name: 'Live page guard',
  sentence: 'Tell me when a live page is unpublished',
  spec: eventSpec() as any,
  state: 'ok',
  pausedReason: null,
  consecutiveErrors: 0,
  nextRunAt: NOW.toISOString(),
  lastRunAt: null,
  lastAlertAt: null,
  lockedUntil: at(10).toISOString(),
  linkOrigin: 'https://admin.example',
  eventCursor: '100',
  foreachState: null,
  goalId: null,
  managedBy: null,
  createdAt: NOW.toISOString(),
  updatedAt: NOW.toISOString(),
  ...over,
});

let seqCounter = 100;
const entry = (over: Partial<AuditEntryView> & { visits?: number; funnelId?: string } = {}): AuditEntryView => {
  const seq = String(++seqCounter);
  const pageId = over.entityId ?? `p${seq}`;
  const { visits = 50, funnelId = 'f1', ...rest } = over;
  return {
    id: `a${seq}`,
    seq,
    occurredAt: at(-1).toISOString(),
    actorKind: 'session',
    actorUserId: 'u9',
    apiKeyId: null,
    agentActionId: null,
    actorLabel: 'Alice',
    ip: '1.2.3.4',
    userAgent: 'ua',
    action: 'page.unpublished',
    entityType: 'page',
    entityId: pageId,
    entityLabel: `Page ${seq}`,
    summary: 'Unpublished',
    changes: null,
    context: { scoped: true, funnelIds: [funnelId], pages: [{ pageId, url: `https://shop.example/${pageId}`, funnelId, visits3d: visits, adVisits3d: 0 }] },
    requestPath: null,
    ...rest,
  };
};

// An in-memory store with the same claim, cursor and key rules as WatchRepository (finishEventRun, applyKeys).
function fakeStore(initial: WatchView) {
  const state = { watch: { ...initial } as WatchView, keys: new Map<string, WatchKeyView>() };
  const runs: (WatchRunView & { startedAtDate: Date })[] = [];
  const applyKeys = (w: Pick<EventRunWrite, 'alerted' | 'seen' | 'at' | 'expireBefore'>) => {
    for (const { key, firstAlertAt } of w.alerted) {
      state.keys.set(key, { key, state: 'alerting', firstAlertAt: firstAlertAt.toISOString(), lastAlertAt: w.at.toISOString(), lastSeenAt: w.at.toISOString() });
    }
    for (const k of w.seen) {
      const row = state.keys.get(k);
      if (row) row.lastSeenAt = w.at.toISOString();
    }
    for (const row of state.keys.values()) {
      if (w.expireBefore && row.state === 'alerting' && new Date(row.lastSeenAt) < w.expireBefore) row.state = 'ok';
    }
    return [...state.keys.values()].filter((r) => r.state === 'alerting').length;
  };
  const holds = (claimedUntil: string | null) => state.watch.lockedUntil === claimedUntil;
  const repo = {
    finishRun: vi.fn(async (watchId: string, patch: Record<string, any>, run: Omit<WatchRunView, 'id' | 'watchId'>, event?: EventRunWrite) => {
      const applied = state.watch.state !== 'paused' && (!event || holds(event.claimedUntil));
      if (applied) {
        const next: Record<string, any> = { ...state.watch, lockedUntil: null };
        for (const [k, v] of Object.entries(patch)) if (v !== undefined) next[k] = iso(v);
        if (event?.cursor !== undefined) next.eventCursor = String(event.cursor);
        state.watch = next as WatchView;
        if (event) {
          const alerting = applyKeys(event);
          if (event.stateFromKeys) state.watch.state = alerting > 0 ? 'alerting' : 'ok';
        }
      } else if (!event || holds(event.claimedUntil)) {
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
      state.watch = { ...state.watch, lockedUntil: null, nextRunAt: write.nextRunAt.toISOString(), ...(write.cursor !== undefined ? { eventCursor: String(write.cursor) } : {}) };
      const alerting = applyKeys({ alerted: [], seen: [], at: write.nextRunAt, expireBefore: write.expireBefore });
      if (state.watch.state === 'ok' || state.watch.state === 'alerting') state.watch.state = alerting > 0 ? 'alerting' : 'ok';
      return true;
    }),
    runStartsSince: vi.fn(async (_id: string, since: Date) => runs.map((r) => r.startedAtDate).filter((d) => d > since)),
    setRunNotified: vi.fn(async (runId: string, notified: any) => {
      const run = runs.find((r) => r.id === runId);
      if (run) run.notified = notified;
    }),
    lastDecisiveOutcome: vi.fn(async () => null),
  };
  // Mimics markDue: never later, and not before the minimum gap after the last run.
  const markDue = (now: Date) => {
    const w = state.watch;
    if (w.state === 'paused') return;
    const gapAt = w.lastRunAt ? new Date(w.lastRunAt).getTime() + EVENT_MIN_RUN_GAP_MS : 0;
    const target = Math.max(now.getTime(), gapAt);
    if (new Date(w.nextRunAt).getTime() > target) state.watch = { ...w, nextRunAt: new Date(target).toISOString() };
  };
  const claimable = (now: Date) =>
    state.watch.state !== 'paused' && new Date(state.watch.nextRunAt) <= now && (!state.watch.lockedUntil || new Date(state.watch.lockedUntil) < now);
  // Mimics claimDue: the watch is handed out with a fresh lock.
  const claim = (now: Date): WatchView => {
    state.watch = { ...state.watch, lockedUntil: new Date(now.getTime() + 600_000).toISOString() };
    return { ...state.watch };
  };
  return { state, runs, repo, claim, markDue, claimable };
}

function fakeSource(all: AuditEntryView[], latest = 999n) {
  const clock = { now: NOW };
  return {
    clock,
    read: vi.fn(async (q: AuditEventQuery) => {
      const hits = all
        .filter((e) => BigInt(e.seq) > q.after && q.actions.includes(e.action))
        .filter((e) => !q.entityType || e.entityType === q.entityType)
        .filter((e) => !q.entityIds || (e.entityId !== null && q.entityIds.includes(e.entityId)))
        .sort((a, b) => Number(BigInt(a.seq) - BigInt(b.seq)))
        .slice(0, q.limit);
      const until = new Date(clock.now.getTime() - q.lagMs);
      const fresh = hits.findIndex((e) => new Date(e.occurredAt) > until);
      return fresh === -1 ? hits : hits.slice(0, fresh);
    }),
    latestSeq: vi.fn(async () => latest),
    hasAfter: vi.fn(async (q: Omit<AuditEventQuery, 'lagMs' | 'limit'>) =>
      all.some(
        (e) =>
          BigInt(e.seq) > q.after &&
          q.actions.includes(e.action) &&
          (!q.entityType || e.entityType === q.entityType) &&
          (!q.entityIds || (e.entityId !== null && q.entityIds.includes(e.entityId))),
      ),
    ),
  };
}

function setup(opts: { watch?: Partial<WatchView>; entries?: AuditEntryView[]; tools?: AgentTool[]; features?: string[]; visible?: any; over?: Partial<WatchRunDeps> } = {}) {
  const store = fakeStore(watchView(opts.watch));
  const source = fakeSource(opts.entries ?? []);
  const attempts: Date[] = [];
  const deps = {
    repository: store.repo,
    tenantId: 't1',
    principalFor: vi.fn(async () => principal(opts.features)),
    toolsFor: vi.fn(async () => opts.tools ?? []),
    notify: vi.fn(async () => [{ channel: 'Me', status: 'sent' }]),
    notifyAdmins: vi.fn(async () => {}),
    events: {
      source,
      keys: { get: vi.fn(async (_id: string, keys: string[]) => new Map([...store.state.keys].filter(([k]) => keys.includes(k)))) },
      repository: store.repo,
      visibleFor: vi.fn(async () => opts.visible ?? { all: true }),
      attempts: {
        record: vi.fn(async (_id: string, when: Date) => void attempts.push(when)),
        since: vi.fn(async (_id: string, since: Date) => attempts.filter((d) => d > since)),
      },
    },
    ...opts.over,
  } as unknown as WatchRunDeps & { notify: ReturnType<typeof vi.fn>; notifyAdmins: ReturnType<typeof vi.fn> };
  const run = (now: Date) => {
    source.clock.now = now;
    return runWatch(store.claim(now), deps, now);
  };
  return { store, source, deps, run, attempts };
}

describe('runEventWatch', () => {
  it('a deleted live page alerts once, naming the page and its former URL', async () => {
    const deleted = entry({ action: 'page.deleted', entityId: 'pg1', entityLabel: 'Summer LP', occurredAt: at(-0.25).toISOString() });
    const { run, deps, store } = setup({ entries: [deleted] });

    const first = await run(NOW);
    expect(first?.outcome).toBe('alert');
    expect(deps.notify).toHaveBeenCalledTimes(1);
    const [, kind, detail] = deps.notify.mock.calls[0] as any[];
    expect(kind).toBe('alert');
    const { body } = renderWatchMessage(store.state.watch, kind, detail);
    expect(body).toContain('1 change matched Live page guard');
    expect(body).toContain('page.deleted Summer LP (https://shop.example/pg1) by Alice at 2026-12-02 09:59 UTC');
    expect(body).toContain('Open: https://admin.example/agent/alerts/r1');
    expect(store.state.watch.eventCursor).toBe(deleted.seq);
    expect(store.state.watch.state).toBe('alerting');
    expect(store.state.watch.lastAlertAt).toBe(NOW.toISOString());

    expect(await run(at(1))).toBeNull();
    expect(deps.notify).toHaveBeenCalledTimes(1);
  });

  it('a bulk unpublish of 23 pages sends one notification listing 20 and the rest as a count', async () => {
    const entries = Array.from({ length: 23 }, () => entry());
    const { run, deps, store } = setup({ entries });
    const out = await run(NOW);
    expect(deps.notify).toHaveBeenCalledTimes(1);
    const detail = deps.notify.mock.calls[0][2] as any;
    expect(detail.events.total).toBe(23);
    expect(detail.events.lines).toHaveLength(20);
    const { body } = renderWatchMessage(store.state.watch, 'alert', detail);
    expect(body.split('\n').filter((l) => l.startsWith('  page.unpublished'))).toHaveLength(20);
    expect(body).toContain('  and 3 more');
    expect((out!.values as any).entries).toBe(23);
    expect((out!.values as any).alerted).toHaveLength(20);
    expect((out!.values as any).alerted[0]).toEqual({ key: `page:${entries[0]!.entityId}`, action: 'page.unpublished', entityLabel: entries[0]!.entityLabel });
    expect(store.state.keys.size).toBe(23);
    expect(store.state.watch.eventCursor).toBe(entries[22]!.seq);
  });

  it('stops at an entry inside the lag window so a late commit of a lower seq is not passed', async () => {
    const old = entry();
    const fresh = entry({ occurredAt: new Date(NOW.getTime() - EVENT_LAG_MS + 1000).toISOString() });
    const later = entry();
    const { run, source, store, deps } = setup({ entries: [old, fresh, later] });
    await run(NOW);
    expect(source.read.mock.calls[0]![0].lagMs).toBe(EVENT_LAG_MS);
    expect(store.state.watch.eventCursor).toBe(old.seq);
    expect((deps.notify.mock.calls[0][2] as any).events.total).toBe(1);

    await run(at(1));
    expect(store.state.watch.eventCursor).toBe(later.seq);
    expect((deps.notify.mock.calls[1][2] as any).events.total).toBe(2);
  });

  it('a run that finishes with entries still pending leaves the watch due within the delay', async () => {
    const old = entry();
    const fresh = entry({ occurredAt: new Date(NOW.getTime() - EVENT_LAG_MS + 1000).toISOString() });
    const entries = [old, fresh];
    const tool: AgentTool = {
      name: 'get_page', description: '', inputSchema: {} as any, kind: 'read',
      run: vi.fn(async () => {
        entries.push(entry({ occurredAt: NOW.toISOString() }));
        return { live: 1 };
      }),
    };
    const spec = eventSpec({ observe: [{ id: 'pg', tool: 'get_page', args: { pageId: '$event.entityId' } }], judge: { tier: 'A', rule: { cmp: '==', left: { path: 'pg.live' }, right: { num: 1 } } } });
    const { run, store } = setup({ entries, tools: [tool], watch: { spec: spec as any } });
    expect((await run(NOW))?.outcome).toBe('alert');
    expect(store.state.watch.eventCursor).toBe(old.seq);
    expect(store.state.watch.nextRunAt).toBe(new Date(NOW.getTime() + EVENT_DISPATCH_DELAY_MS).toISOString());

    const inLag = setup({ entries: [entry({ occurredAt: new Date(NOW.getTime() - 1000).toISOString() })] });
    expect(await inLag.run(NOW)).toBeNull();
    expect(inLag.store.state.watch.nextRunAt).toBe(new Date(NOW.getTime() + EVENT_DISPATCH_DELAY_MS).toISOString());
  });

  it('twenty changes arriving as twenty separate dispatches within a minute produce at most two notifications', async () => {
    const entries = Array.from({ length: 20 }, (_, i) => entry({ occurredAt: new Date(NOW.getTime() + i * 1000).toISOString() }));
    const { store, source, deps } = setup({ entries, watch: { lockedUntil: null, nextRunAt: at(24 * 60).toISOString() } });
    // What the dispatcher and the cron do: mark the watch due, then run it if it can be claimed now.
    const dispatch = async (now: Date) => {
      store.markDue(now);
      if (!store.claimable(now)) return;
      source.clock.now = now;
      await runWatch(store.claim(now), deps, now);
    };
    for (let i = 0; i < 20; i++) await dispatch(new Date(NOW.getTime() + i * 1000 + EVENT_DISPATCH_DELAY_MS));
    expect(new Date(store.state.watch.nextRunAt).getTime()).toBeLessThanOrEqual(NOW.getTime() + EVENT_DISPATCH_DELAY_MS + EVENT_MIN_RUN_GAP_MS);
    await dispatch(at(5));
    const alerts = deps.notify.mock.calls.filter((c: any[]) => c[1] === 'alert');
    expect(alerts.length).toBeLessThanOrEqual(2);
    expect(alerts.reduce((n: number, c: any[]) => n + c[2].events.total, 0)).toBe(20);
    expect(store.state.watch.eventCursor).toBe(entries[19]!.seq);
  });

  it('a run whose claim was taken over records nothing on the watch and sends nothing', async () => {
    const e = entry();
    const { store, deps, source } = setup({ entries: [e] });
    const first = store.claim(NOW);
    const second = store.claim(at(11));
    const [a, b] = await Promise.all([runWatch(first, deps, NOW), runWatch(second, deps, at(11))]);
    expect([a, b?.outcome]).toEqual([null, 'alert']);
    expect(store.runs).toHaveLength(1);
    expect(deps.notify).toHaveBeenCalledTimes(1);
    expect(store.state.watch.eventCursor).toBe(e.seq);
    expect(source.read).toHaveBeenCalledTimes(2);
    expect(store.state.watch.lockedUntil).toBeNull();
  });

  it('pauses when the owner loses PAGES and stops reading page events', async () => {
    const { run, deps, store, source } = setup({ entries: [entry()], features: ['AGENT_WATCHES'] });
    const out = await run(NOW);
    expect(out?.outcome).toBe('paused');
    expect(store.state.watch.state).toBe('paused');
    expect(store.state.watch.pausedReason).toBe(pausedMissingAction('page.unpublished'));
    expect(store.state.watch.eventCursor).toBe('100');
    expect(source.read).not.toHaveBeenCalled();
    expect(deps.notifyAdmins).toHaveBeenCalledTimes(1);
    expect(deps.notify).not.toHaveBeenCalled();
  });

  it('a key alerting within its cooldown is not sent again, another key is, and it sends again after the cooldown', async () => {
    const entries = [entry({ entityId: 'pA' }), entry({ entityId: 'pA', occurredAt: at(29).toISOString() }), entry({ entityId: 'pB', occurredAt: at(29).toISOString() }), entry({ entityId: 'pA', occurredAt: at(70).toISOString() })];
    const { run, deps, store } = setup({ entries });
    await run(NOW);
    expect((deps.notify.mock.calls[0][2] as any).events.lines.map((l: any) => l.label)).toEqual([entries[0]!.entityLabel]);

    const second = await run(at(30));
    expect(second?.outcome).toBe('alert');
    expect(deps.notify).toHaveBeenCalledTimes(2);
    expect((deps.notify.mock.calls[1][2] as any).events.lines.map((l: any) => l.label)).toEqual([entries[2]!.entityLabel]);
    expect(store.state.keys.get('page:pA')!.lastAlertAt).toBe(NOW.toISOString());

    await run(at(71));
    expect(deps.notify).toHaveBeenCalledTimes(3);
    expect(store.state.keys.get('page:pA')!.lastAlertAt).toBe(at(71).toISOString());
    expect(store.state.keys.get('page:pA')!.firstAlertAt).toBe(NOW.toISOString());
  });

  it('a held-back match keeps the key alerting past the cooldown from its last send and keeps firstAlertAt', async () => {
    const entries = [
      entry({ entityId: 'pA' }),
      entry({ entityId: 'pA', occurredAt: at(50).toISOString() }),
      entry({ entityId: 'pA', visits: 1, occurredAt: at(80).toISOString() }),
      entry({ entityId: 'pA', occurredAt: at(99).toISOString() }),
    ];
    const { run, deps, store } = setup({ entries });
    await run(NOW);
    await run(at(51));
    expect(deps.notify).toHaveBeenCalledTimes(1);
    expect(store.state.keys.get('page:pA')!.lastSeenAt).toBe(at(51).toISOString());
    expect(await run(at(65))).toBeNull();
    expect(store.state.keys.get('page:pA')!.state).toBe('alerting');
    expect(store.state.watch.state).toBe('alerting');
    await run(at(100));
    expect(deps.notify).toHaveBeenCalledTimes(2);
    expect(store.state.keys.get('page:pA')!.firstAlertAt).toBe(NOW.toISOString());
  });

  it('a non-matching entry does not keep an alerting key alive', async () => {
    const entries = [entry({ entityId: 'pA' }), entry({ entityId: 'pA', visits: 1, occurredAt: at(50).toISOString() })];
    const { run, store } = setup({ entries });
    await run(NOW);
    await run(at(51));
    await run(at(61));
    expect(store.state.keys.get('page:pA')!.state).toBe('ok');
    expect(store.state.watch.state).toBe('ok');
  });

  it('alerting keys go back to ok after the cooldown with no new alert, without a recovery message', async () => {
    const { run, deps, store } = setup({ entries: [entry({ entityId: 'pA' })] });
    await run(NOW);
    expect(store.state.watch.state).toBe('alerting');
    expect(await run(at(61))).toBeNull();
    expect(store.state.keys.get('page:pA')!.state).toBe('ok');
    expect(store.state.watch.state).toBe('ok');
    expect(deps.notify).toHaveBeenCalledTimes(1);
  });

  it('skips entries outside the owner visible funnels and still advances the cursor', async () => {
    const hidden = entry({ funnelId: 'f2' });
    const shown = entry({ funnelId: 'f1', visits: 1 });
    const hidden2 = entry({ funnelId: 'f3' });
    const { run, deps, store } = setup({ entries: [hidden, shown, hidden2], visible: { all: false, funnelIds: ['f1'] } });
    const out = await run(NOW);
    expect(out?.outcome).toBe('ok');
    expect(out?.values).toEqual({ entries: 1, alerted: [], skipped: 2 });
    expect(JSON.stringify(out?.observation)).not.toContain(hidden.entityId!);
    expect(store.state.watch.eventCursor).toBe(hidden2.seq);
    expect(deps.notify).not.toHaveBeenCalled();
  });

  it('a tier A rule reads event.context.pages.0.visits3d and minSample applies per entry', async () => {
    const quiet = entry({ visits: 3 });
    const busy = entry({ visits: 40 });
    const spec = eventSpec({
      judge: { tier: 'A', rule: { cmp: '>', left: { path: 'event.context.pages.0.visits3d' }, right: { num: 10 } }, minSample: { path: 'event.context.pages.0.visits3d', min: 5 } },
    });
    const { run, deps } = setup({ entries: [quiet, busy], watch: { spec: spec as any } });
    const out = await run(NOW);
    expect(out?.outcome).toBe('alert');
    const evaluated = (out!.observation as any).entries;
    expect(evaluated.map((e: any) => e.outcome)).toEqual(['skipped', 'alert']);
    expect(evaluated[1].values).toEqual({ 'event.context.pages.0.visits3d': 40 });
    expect((deps.notify.mock.calls[0][2] as any).events.lines[0].label).toBe(busy.entityLabel);
  });

  it('runs observe steps per entry with $event macros resolved', async () => {
    const tool: AgentTool = { name: 'get_page', description: '', inputSchema: {} as any, kind: 'read', run: vi.fn(async (args: any) => ({ live: args.pageId === 'pX' ? 1 : 0 })) };
    const spec = eventSpec({
      observe: [{ id: 'pg', tool: 'get_page', args: { pageId: '$event.entityId', day: '$today' } }],
      judge: { tier: 'A', rule: { cmp: '==', left: { path: 'pg.live' }, right: { num: 1 } } },
    });
    const { run } = setup({ entries: [entry({ entityId: 'pX' }), entry({ entityId: 'pY' })], tools: [tool], watch: { spec: spec as any } });
    const out = await run(NOW);
    expect(tool.run).toHaveBeenCalledWith({ pageId: 'pX', day: '2026-12-02' });
    expect(tool.run).toHaveBeenCalledWith({ pageId: 'pY', day: '2026-12-02' });
    expect((out!.values as any).alerted.map((a: any) => a.key)).toEqual(['page:pX']);
  });

  it('a slow observe step that reaches the deadline stops before the finish: nothing written, the watch stays claimed and due', async () => {
    let clock = 1_000_000;
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const tool: AgentTool = {
        name: 'get_page',
        description: '',
        inputSchema: {} as any,
        kind: 'read',
        run: vi.fn(async () => {
          clock += 30_000;
          return { live: 1 };
        }),
      };
      const spec = eventSpec({
        observe: [{ id: 'pg', tool: 'get_page', args: { pageId: '$event.entityId' } }],
        judge: { tier: 'A', rule: { cmp: '==', left: { path: 'pg.live' }, right: { num: 1 } } },
      });
      const { run, deps, store } = setup({ entries: [entry()], tools: [tool], watch: { spec: spec as any }, over: { deadline: clock + 25_000 } });
      const before = { cursor: store.state.watch.eventCursor, nextRunAt: store.state.watch.nextRunAt };
      expect(await run(NOW)).toBeNull();
      expect(tool.run).toHaveBeenCalledTimes(1);
      expect(store.repo.finishRun).not.toHaveBeenCalled();
      expect(store.repo.finishIdle).not.toHaveBeenCalled();
      expect(deps.notify).not.toHaveBeenCalled();
      expect(store.state.watch.eventCursor).toBe(before.cursor);
      expect(store.state.watch.nextRunAt).toBe(before.nextRunAt);
      expect(store.state.watch.lockedUntil).not.toBeNull();
    } finally {
      now.mockRestore();
    }
  });

  it('a cron run that uses up its time budget keeps its progress, is recorded, and leaves the rest due', async () => {
    let clock = 1_000_000;
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const tool: AgentTool = {
        name: 'get_page', description: '', inputSchema: {} as any, kind: 'read',
        run: vi.fn(async () => {
          clock += 50_000;
          return { live: 1 };
        }),
      };
      const spec = eventSpec({
        observe: [{ id: 'pg', tool: 'get_page', args: { pageId: '$event.entityId' } }],
        judge: { tier: 'A', rule: { cmp: '==', left: { path: 'pg.live' }, right: { num: 1 } } },
      });
      const entries = Array.from({ length: 5 }, () => entry());
      const { run, deps, store } = setup({ entries, tools: [tool], watch: { spec: spec as any } });
      const out = await run(NOW);
      expect(EVENT_RUN_BUDGET_MS).toBe(120_000);
      expect(tool.run).toHaveBeenCalledTimes(3);
      expect(out?.outcome).toBe('alert');
      expect((out!.values as any).entries).toBe(3);
      expect(store.runs).toHaveLength(1);
      expect(store.state.watch.eventCursor).toBe(entries[2]!.seq);
      expect(store.state.watch.nextRunAt).toBe(NOW.toISOString());
      expect(deps.notify).toHaveBeenCalledTimes(1);
      expect((deps.notify.mock.calls[0][2] as any).events.total).toBe(3);
    } finally {
      now.mockRestore();
    }
  });

  it('a run within the deadline finishes and notifies as usual', async () => {
    const { run, deps } = setup({ entries: [entry({ action: 'page.deleted' })], over: { deadline: Date.now() + 25_000 } });
    expect((await run(NOW))?.outcome).toBe('alert');
    expect(deps.notify).toHaveBeenCalledTimes(1);
  });

  it('a watch without a cursor starts at the newest entry and alerts on nothing old', async () => {
    const { run, deps, store, source } = setup({ entries: [entry()], watch: { eventCursor: null } });
    expect(await run(NOW)).toBeNull();
    expect(store.state.watch.eventCursor).toBe('999');
    expect(source.read).not.toHaveBeenCalled();
    expect(deps.notify).not.toHaveBeenCalled();
    expect(store.runs).toHaveLength(0);
  });

  it('with nothing new it records no run and waits a day', async () => {
    const { run, store } = setup();
    expect(await run(NOW)).toBeNull();
    expect(store.runs).toHaveLength(0);
    expect(store.state.watch.nextRunAt).toBe(new Date(NOW.getTime() + EVENT_IDLE_MS).toISOString());
    expect(store.state.watch.lockedUntil).toBeNull();
  });

  it('a full batch stays due so the rest is read after the minimum gap', async () => {
    const entries = Array.from({ length: EVENT_BATCH + 5 }, () => entry({ visits: 1 }));
    const { run, store } = setup({ entries });
    await run(NOW);
    expect(store.state.watch.eventCursor).toBe(entries[EVENT_BATCH - 1]!.seq);
    expect(store.state.watch.nextRunAt).toBe(NOW.toISOString());
    expect(await run(NOW)).toBeNull();
    expect(store.state.watch.nextRunAt).toBe(at(1).toISOString());
    await run(at(1));
    expect(store.state.watch.eventCursor).toBe(entries[EVENT_BATCH + 4]!.seq);
    expect(store.state.watch.nextRunAt).toBe(new Date(at(1).getTime() + EVENT_IDLE_MS).toISOString());
  });

  it('a tool error stops at the entry, keeps it for a retry, and gives up on it after the error streak', async () => {
    const tool: AgentTool = { name: 'get_page', description: '', inputSchema: {} as any, kind: 'read', run: vi.fn(async () => { throw new ToolAccessError('Page not found.'); }) };
    const spec = eventSpec({ observe: [{ id: 'pg', tool: 'get_page', args: { pageId: '$event.entityId' } }], judge: { tier: 'A', rule: { cmp: '==', left: { path: 'pg.live' }, right: { num: 1 } } } });
    const [a, b] = [entry(), entry()];
    const { run, store, deps } = setup({ entries: [a, b], tools: [tool], watch: { spec: spec as any } });
    expect((await run(NOW))?.outcome).toBe('error');
    expect(store.state.watch.eventCursor).toBe('100');
    expect(store.state.watch.nextRunAt).toBe(new Date(NOW.getTime() + EVENT_RETRY_MS).toISOString());
    await run(at(5));
    expect(store.state.watch.eventCursor).toBe('100');
    await run(at(10));
    expect(store.state.watch.consecutiveErrors).toBe(3);
    expect(store.state.watch.state).toBe('error');
    expect(store.state.watch.eventCursor).toBe(a.seq);
    expect(deps.notify).toHaveBeenCalledTimes(1);
    expect(deps.notify.mock.calls[0][1]).toBe('error');
  });

  describe('tiers B and C', () => {
    const bSpec = eventSpec({ judge: { tier: 'B', question: 'Is this page live?', observeIds: [] } });
    const llm = (alert: boolean) => ({ judge: vi.fn(async () => ({ kind: 'verdict', alert, reason: 'It had traffic' })), explain: vi.fn(async () => null) });

    it('B receives the event as data and its reason reaches the line', async () => {
      const model = llm(true);
      const e = entry();
      const { run, deps } = setup({ entries: [e], watch: { spec: bSpec as any }, over: { llm: model as any } });
      await run(NOW);
      const call = (model.judge.mock.calls[0] as any[])[0];
      expect(call.tier).toBe('B');
      expect(call.data.event.entityId).toBe(e.entityId);
      expect(call.data.event).not.toHaveProperty('ip');
      expect((deps.notify.mock.calls[0][2] as any).events.lines[0].reason).toBe('It had traffic');
    });

    it('runs at most 12 times per rolling hour and stays due until allowed', async () => {
      const model = llm(false);
      const entries = Array.from({ length: 14 }, (_, i) => entry({ occurredAt: at(i * 4 - 1).toISOString() }));
      const { run, store } = setup({ entries, watch: { spec: bSpec as any }, over: { llm: model as any } });
      for (let i = 0; i < 12; i++) await run(at(i * 4));
      expect(store.runs).toHaveLength(12);
      expect(await run(at(48))).toBeNull();
      expect(store.runs).toHaveLength(12);
      expect(store.state.watch.nextRunAt).toBe(at(60).toISOString());
      expect(model.judge).toHaveBeenCalledTimes(12);
      await run(at(60));
      expect(store.runs).toHaveLength(13);
    });

    it('runs that lose their claim still count toward the hourly cap', async () => {
      const entries = [entry()];
      let stealAt = 0;
      const model = {
        judge: vi.fn(async () => {
          store.claim(at(stealAt));
          return { kind: 'verdict', alert: true, reason: 'x' };
        }),
        explain: vi.fn(async () => null),
      };
      const { run, store, deps } = setup({ entries, watch: { spec: bSpec as any }, over: { llm: model as any } });
      for (let i = 0; i < 12; i++) {
        stealAt = i * 4 + 1;
        expect(await run(at(i * 4))).toBeNull();
      }
      expect(store.runs).toHaveLength(0);
      expect(model.judge).toHaveBeenCalledTimes(12);
      expect(await run(at(48))).toBeNull();
      expect(model.judge).toHaveBeenCalledTimes(12);
      expect(store.state.watch.nextRunAt).toBe(at(60).toISOString());
      expect(deps.notify).not.toHaveBeenCalled();
    });

    it('runs cut short by the time budget count toward the hourly cap', async () => {
      let clock = 1_000_000;
      const now = vi.spyOn(Date, 'now').mockImplementation(() => clock);
      try {
        const model = {
          judge: vi.fn(async () => {
            clock += EVENT_RUN_BUDGET_MS;
            return { kind: 'verdict', alert: false, reason: 'x' };
          }),
          explain: vi.fn(async () => null),
        };
        const entries = Array.from({ length: 30 }, () => entry());
        const { run, store } = setup({ entries, watch: { spec: bSpec as any }, over: { llm: model as any } });
        for (let i = 0; i < 12; i++) await run(at(i * 4));
        expect(store.runs).toHaveLength(12);
        expect(store.state.watch.eventCursor).toBe(entries[11]!.seq);
        expect(await run(at(48))).toBeNull();
        expect(model.judge).toHaveBeenCalledTimes(12);
        expect(store.state.watch.nextRunAt).toBe(at(60).toISOString());
      } finally {
        now.mockRestore();
      }
    });

    it('a spent AI allowance keeps the entry for later', async () => {
      const model = { judge: vi.fn(async () => ({ kind: 'over-budget' })), explain: vi.fn() };
      const { run, store } = setup({ entries: [entry()], watch: { spec: bSpec as any }, over: { llm: model as any } });
      const out = await run(NOW);
      expect(out?.outcome).toBe('skipped');
      expect(out?.error).toBe(BUDGET_EXHAUSTED_RUN);
      expect(store.state.watch.eventCursor).toBe('100');
      expect(store.state.watch.nextRunAt).toBe(new Date(NOW.getTime() + EVENT_RETRY_MS).toISOString());
    });
  });
});
