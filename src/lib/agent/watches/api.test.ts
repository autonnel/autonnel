import { describe, expect, it, vi } from 'vitest';
import { handleDeleteWatch, handleListWatchRuns, handleListWatches, handlePatchWatch, NO_RUN_IN_WINDOW, type WatchesApiDeps } from './api';
import type { WatchView } from './types';
import { PermissionSet } from '@/modules/shared-kernel/permission-set';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';
import type { Principal } from '@/modules/shared-kernel/principal';
import type { VisibleFunnels } from '@/lib/plugins/types';
import type { GoalView } from '../goals/repository';

const NOW = new Date('2026-12-02T10:00:00Z');

const viewer = (...features: string[]): Principal => ({
  kind: 'user',
  userId: 'u2',
  tenantId: 't1',
  permissions: PermissionSet.of(features.map(toFeatureKey)),
});
const ANALYST = viewer('AGENT_WATCHES', 'ANALYTICS');

function watch(over: Partial<WatchView> = {}, cron = '0 9 * * *'): WatchView {
  return {
    id: 'w1',
    ownerId: 'u1',
    name: 'Paid drop',
    sentence: 'Tell me when paid orders drop',
    spec: {
      schedule: { cron, timezone: 'UTC' },
      observe: [],
      judge: { tier: 'A', rule: { cmp: '>', left: { num: 1 }, right: { num: 0 } } },
      notify: {
        channels: [
          { type: 'me' },
          { type: 'pairing', pairingId: 'p1' },
          { type: 'slack', webhookUrl: 'https://hooks.slack.com/services/T0/B0/SECRET' },
          { type: 'webhook', url: 'https://example.com/hook?token=abc', secret: 'topsecret' },
        ],
      },
      cooldownMinutes: 60,
    } as WatchView['spec'],
    state: 'error',
    pausedReason: null,
    consecutiveErrors: 3,
    nextRunAt: '2026-12-03T09:00:00.000Z',
    lastRunAt: null,
    lastAlertAt: null,
    lockedUntil: null,
    linkOrigin: null,
    eventCursor: null,
    foreachState: null,
    goalId: null,
    managedBy: null,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...over,
  };
}

function deps(w: WatchView | null = watch()) {
  const update = vi.fn(async (_id: string, patch: any) => (w ? { ...w, ...patch } : null));
  const remove = vi.fn(async (id: string) => id === 'w1');
  const d: WatchesApiDeps = {
    repository: {
      list: vi.fn(async () => (w ? [w] : [])),
      get: vi.fn(async (id: string) => (w && id === w.id ? w : null)),
      listRuns: vi.fn(async () => []),
      remove,
      update,
    } as any,
    users: vi.fn(async (ids: string[]) => [{ id: 'u1', name: 'Ann', email: 'ann@x.com' }, { id: 'u2', name: null, email: 'bob@x.com' }].filter((u) => ids.includes(u.id))),
    pairingNames: async () => new Map([['p1', 'Ops']]),
    now: () => NOW,
    visibleFunnels: vi.fn(async (_userId: string) => ({ all: true }) as VisibleFunnels),
    latestAuditSeq: vi.fn(async () => 99n),
    alertingKeys: vi.fn(async (ids: string[]) => new Map(ids.map((id) => [id, 2]))),
    goals: vi.fn(async () => []),
  };
  return { d, update, remove };
}

describe('watches api goals', () => {
  const goal = (over: Partial<GoalView> = {}): GoalView => ({
    id: 'g1',
    ownerId: 'u1',
    conversationId: 'c1',
    text: 'Keep checkout healthy',
    status: 'active',
    reviewDueAt: '2026-12-03T10:00:00.000Z',
    reviewReason: 'daily',
    lastReviewAt: '2026-12-02T09:00:00.000Z',
    lastReviewNote: 'Checked both watches; nothing changed.',
    reviewState: 'ok',
    createdAt: NOW.toISOString(),
    ...over,
  });

  it('lists goals with owner and review state, and marks each watch with its goal', async () => {
    const metricWatch = watch({ goalId: 'g1', managedBy: 'agent' });
    metricWatch.spec.observe = [{ id: 'm', tool: 'query_metric', args: {} }];
    const { d } = deps(metricWatch);
    d.goals = vi.fn(async () => [goal(), goal({ id: 'g2', ownerId: 'u2', reviewState: 'no_model', lastReviewAt: null, lastReviewNote: null, conversationId: null })]);
    const body = (await (await handleListWatches(d, viewer('AGENT_WATCHES'))).json()) as any;
    expect(body.watches[0]).toMatchObject({ id: 'w1', goalId: 'g1', managedBy: 'agent' });
    expect(body.goals).toEqual([
      {
        id: 'g1',
        text: 'Keep checkout healthy',
        ownerName: 'Ann',
        status: 'active',
        conversationId: null,
        reviewState: 'ok',
        lastReviewAt: '2026-12-02T09:00:00.000Z',
        lastReviewNote: null,
        canDelete: false,
      },
      expect.objectContaining({ id: 'g2', ownerName: 'bob@x.com', reviewState: 'no_model', conversationId: null, canDelete: true }),
    ]);
  });

  it('gives the conversation only to the goal owner, whose conversation it is', async () => {
    const { d } = deps();
    d.goals = vi.fn(async () => [goal({ ownerId: 'u2' })]);
    const body = (await (await handleListWatches(d, viewer('AGENT_WATCHES'))).json()) as any;
    expect(body.goals[0]).toMatchObject({ conversationId: 'c1', canDelete: true });
  });

  it('sends the review note to the owner, and to others only when they can read every goal watch', async () => {
    const metricWatch = watch({ goalId: 'g1', managedBy: 'agent' });
    metricWatch.spec.observe = [{ id: 'm', tool: 'query_metric', args: {} }];
    const note = async (principal: Principal, visible: VisibleFunnels = { all: true }, ownerId = 'u1') => {
      const { d } = deps(metricWatch);
      d.goals = vi.fn(async () => [goal({ ownerId })]);
      d.visibleFunnels = vi.fn(async () => visible);
      return ((await (await handleListWatches(d, principal)).json()) as any).goals[0].lastReviewNote;
    };
    const text = 'Checked both watches; nothing changed.';
    expect(await note(viewer('AGENT_WATCHES', 'ANALYTICS'))).toBe(text);
    expect(await note(viewer('AGENT_WATCHES'))).toBeNull();
    expect(await note(viewer('AGENT_WATCHES', 'ANALYTICS'), { all: false, funnelIds: ['f1'] })).toBeNull();
    expect(await note(viewer('AGENT_WATCHES'), { all: false, funnelIds: [] }, 'u2')).toBe(text);
  });

  it('a goal without watches shows its note only to the owner or a viewer who sees every funnel', async () => {
    const { d } = deps(null);
    d.goals = vi.fn(async () => [goal()]);
    d.visibleFunnels = vi.fn(async () => ({ all: false, funnelIds: [] }) as VisibleFunnels);
    expect(((await (await handleListWatches(d, viewer('AGENT_WATCHES'))).json()) as any).goals[0].lastReviewNote).toBeNull();
    d.visibleFunnels = vi.fn(async () => ({ all: true }) as VisibleFunnels);
    expect(((await (await handleListWatches(d, viewer('AGENT_WATCHES'))).json()) as any).goals[0].lastReviewNote).toBe('Checked both watches; nothing changed.');
  });

  it('lets a Settings: Agent viewer delete every goal', async () => {
    const { d } = deps();
    d.goals = vi.fn(async () => [goal()]);
    const body = (await (await handleListWatches(d, viewer('AGENT_WATCHES', 'SETTINGS_AGENT'))).json()) as any;
    expect(body.goals[0].canDelete).toBe(true);
  });

  it('a person-created watch has no goal', async () => {
    const body = (await (await handleListWatches(deps().d)).json()) as any;
    expect(body.watches[0]).toMatchObject({ goalId: null, managedBy: null });
    expect(body.goals).toEqual([]);
  });
});

describe('watches api', () => {
  it('lists watches without secrets', async () => {
    const res = await handleListWatches(deps().d);
    const text = await res.text();
    expect(text).not.toContain('SECRET');
    expect(text).not.toContain('topsecret');
    expect(text).not.toContain('token=abc');
    const [row] = JSON.parse(text).watches;
    expect(row.channels).toEqual(["Owner's notification method", 'Pairing: Ops', 'Slack (hooks.slack.com)', 'Webhook (example.com)']);
    expect(row.ownerName).toBe('Ann');
    expect(row.cron).toBe('0 9 * * *');
    expect(row.tier).toBe('A');
    expect(row.reading).toBe('1 > 0');
  });

  it('lists an AI-judged watch with its tier and reading', async () => {
    const base = watch();
    const b = watch({ spec: { ...base.spec, judge: { tier: 'B', question: 'Is paid low?', observeIds: ['m'] } } as WatchView['spec'] });
    const [row] = ((await (await handleListWatches(deps(b).d)).json()) as { watches: any[] }).watches;
    expect(row).toMatchObject({ tier: 'B', reading: 'Asks: Is paid low?' });
  });

  it('pauses with the user name, then resume recomputes the next run', async () => {
    const { d, update } = deps();
    const paused = await handlePatchWatch({ id: 'w1', body: { paused: true }, userId: 'u2' }, d);
    expect(paused.status).toBe(200);
    expect(update).toHaveBeenLastCalledWith('w1', { state: 'paused', pausedReason: 'Paused by bob@x.com' });
    (d.repository.get as any).mockResolvedValue(watch({ state: 'paused', pausedReason: 'x' }));
    const resumed = await handlePatchWatch({ id: 'w1', body: { paused: false }, userId: 'u1' }, d);
    expect(resumed.status).toBe(200);
    const patch = update.mock.calls.at(-1)![1] as any;
    expect(patch).toMatchObject({ state: 'ok', consecutiveErrors: 0, pausedReason: null });
    expect(patch.nextRunAt.toISOString()).toBe('2026-12-03T09:00:00.000Z');
  });

  it('pausing an already paused watch keeps its reason', async () => {
    const { d, update } = deps(watch({ state: 'paused', pausedReason: 'The owner is no longer an active member.' }));
    const res = await handlePatchWatch({ id: 'w1', body: { paused: true }, userId: 'u2' }, d);
    expect(res.status).toBe(200);
    expect(update).not.toHaveBeenCalled();
    expect(((await res.json()) as { pausedReason: string }).pausedReason).toBe('The owner is no longer an active member.');
  });

  it('resuming a watch that is not paused changes nothing', async () => {
    const { d, update } = deps(watch({ state: 'alerting', consecutiveErrors: 0 }));
    const res = await handlePatchWatch({ id: 'w1', body: { paused: false }, userId: 'u1' }, d);
    expect(res.status).toBe(200);
    expect(update).not.toHaveBeenCalled();
    expect(((await res.json()) as { state: string }).state).toBe('alerting');
  });

  it('strips urls from run errors and notification errors', async () => {
    const { d } = deps();
    (d.repository.listRuns as any).mockResolvedValueOnce([
      {
        id: 'r1', watchId: 'w1', startedAt: NOW.toISOString(), ms: 1, outcome: 'error', values: null, observation: null,
        error: 'POST https://hooks.slack.com/services/T/B/x failed',
        notified: [{ channel: 'Slack', status: 'failed', error: 'fetch https://example.com/hook?token=abc: timeout' }],
      },
    ]);
    const text = await (await handleListWatchRuns({ id: 'w1', limit: null, principal: ANALYST }, d)).text();
    expect(text).not.toContain('services/T/B/x');
    expect(text).not.toContain('token=abc');
    const [run] = JSON.parse(text).runs;
    expect(run.error).toBe('POST hooks.slack.com failed');
    expect(run.notified[0].error).toBe('fetch example.com timeout');
  });

  it('hides run data from a viewer who cannot read the observed tools', async () => {
    const metricWatch = watch();
    metricWatch.spec.observe = [{ id: 'm', tool: 'query_metric', args: {} }];
    const rows = [
      { id: 'r1', watchId: 'w1', startedAt: NOW.toISOString(), ms: 1, outcome: 'alert', values: { 'm.total.paid': 3 }, observation: null, error: null,
        notified: [{ channel: 'Slack', status: 'failed', error: 'timeout at hooks.slack.com' }] },
      { id: 'r2', watchId: 'w1', startedAt: NOW.toISOString(), ms: 1, outcome: 'error', values: null, observation: null, error: 'm (query_metric): revenue 1234 for funnel x', notified: null },
    ];
    const read = async (principal: Principal, all = true) => {
      const { d } = deps(metricWatch);
      (d.repository.listRuns as any).mockResolvedValueOnce(rows);
      (d.visibleFunnels as any).mockResolvedValue(all ? { all: true } : { all: false, funnelIds: ['f1'] });
      return JSON.parse(await (await handleListWatchRuns({ id: 'w1', limit: null, principal }, d)).text()).runs;
    };
    const hidden = [
      { id: 'r1', startedAt: NOW.toISOString(), ms: 1, outcome: 'alert', values: null, error: null, notified: [{ channel: 'Slack', status: 'failed' }] },
      { id: 'r2', startedAt: NOW.toISOString(), ms: 1, outcome: 'error', values: null, error: 'The run failed.', notified: null },
    ];
    expect(await read(viewer('AGENT_WATCHES'))).toEqual(hidden);
    expect(await read(ANALYST, false)).toEqual(hidden);
    const shown = await read(ANALYST);
    expect(shown[0].values).toEqual({ 'm.total.paid': 3 });
    expect(shown[1].error).toBe('m (query_metric): revenue 1234 for funnel x');
  });

  it('rejects resume when the schedule has no run in 31 days', async () => {
    const { d, update } = deps(watch({ state: 'paused' }, '0 0 30 2 *'));
    const res = await handlePatchWatch({ id: 'w1', body: { paused: false }, userId: 'u1' }, d);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe(NO_RUN_IN_WINDOW);
    expect(update).not.toHaveBeenCalled();
  });

  it('validates the patch body and 404s unknown ids', async () => {
    const { d } = deps();
    expect((await handlePatchWatch({ id: 'w1', body: { paused: 'x' }, userId: 'u1' }, d)).status).toBe(400);
    expect((await handlePatchWatch({ id: 'nope', body: { paused: true }, userId: 'u1' }, d)).status).toBe(404);
  });

  it('deletes, and 404s an unknown id', async () => {
    const { d } = deps();
    expect((await handleDeleteWatch('w1', d)).status).toBe(200);
    expect((await handleDeleteWatch('nope', d)).status).toBe(404);
  });

  it('lists runs with a capped limit and 404s unknown watches', async () => {
    const { d } = deps();
    expect((await handleListWatchRuns({ id: 'w1', limit: '500', principal: ANALYST }, d)).status).toBe(200);
    expect(d.repository.listRuns).toHaveBeenCalledWith('w1', 50);
    await handleListWatchRuns({ id: 'w1', limit: null, principal: ANALYST }, d);
    expect(d.repository.listRuns).toHaveBeenLastCalledWith('w1', 20);
    expect((await handleListWatchRuns({ id: 'nope', limit: null, principal: ANALYST }, d)).status).toBe(404);
  });

  describe('event watches', () => {
    const eventWatch = (over: Partial<WatchView> = {}) =>
      watch({
        spec: {
          trigger: { events: { actions: ['page.deleted'], timezone: 'UTC' } },
          observe: [],
          judge: { tier: 'A', rule: { cmp: '>', left: { path: 'event.context.pages.0.visits3d' }, right: { num: 0 } } },
          notify: { channels: [{ type: 'me' }] },
          cooldownMinutes: 60,
        } as WatchView['spec'],
        state: 'alerting',
        eventCursor: '7',
        ...over,
      });

    it('lists the trigger and the number of alerting entities', async () => {
      const { d } = deps(eventWatch());
      const [row] = ((await (await handleListWatches(d)).json()) as { watches: any[] }).watches;
      expect(row).toMatchObject({ cron: null, timezone: null, trigger: 'When: page deleted', alertingKeys: 2 });
      expect(d.alertingKeys).toHaveBeenCalledWith(['w1']);
      const [scheduled] = ((await (await handleListWatches(deps().d)).json()) as { watches: any[] }).watches;
      expect(scheduled.alertingKeys).toBeNull();
    });

    it('a collection watch shows how many items it checks and how many are alerting', async () => {
      const { d } = deps(
        watch({
          spec: {
            schedule: { cron: '*/15 * * * *', timezone: 'UTC' },
            forEach: { tool: 'list_live_pages', args: {}, key: 'pageId' },
            observe: [],
            judge: { tier: 'A', rule: { cmp: '>', left: { path: 'item.adVisits' }, right: { num: 0 } } },
            notify: { channels: [{ type: 'me' }] },
            cooldownMinutes: 60,
          } as WatchView['spec'],
          foreachState: { lastKey: 'item:p9', rotationStartedAt: NOW.toISOString(), rotationRuns: 1, total: 120, lastRotationRuns: null, coverageWarnedAt: null },
        }),
      );
      const [row] = ((await (await handleListWatches(d)).json()) as { watches: any[] }).watches;
      expect(row).toMatchObject({ collection: true, collectionItems: 120, alertingKeys: 2, cron: '*/15 * * * *' });
      const [scheduled] = ((await (await handleListWatches(deps().d)).json()) as { watches: any[] }).watches;
      expect(scheduled).toMatchObject({ collection: false, collectionItems: null });
    });

    it('resume moves the cursor to the newest audit entry', async () => {
      const { d, update } = deps(eventWatch({ state: 'paused', pausedReason: 'x' }));
      const res = await handlePatchWatch({ id: 'w1', body: { paused: false }, userId: 'u1' }, d);
      expect(res.status).toBe(200);
      expect(update.mock.calls[0][1]).toMatchObject({ state: 'ok', pausedReason: null, nextRunAt: NOW, eventCursor: 99n });
    });

    it('shows run entries only to a viewer holding the trigger permissions', async () => {
      const runRow = { id: 'r1', watchId: 'w1', startedAt: NOW.toISOString(), ms: 1, outcome: 'alert', values: { entries: 1, alerted: [{ key: 'page:p1', action: 'page.deleted', entityLabel: 'Landing' }], skipped: 0 }, observation: null, error: null, notified: null };
      const read = async (principal: Principal) => {
        const { d } = deps(eventWatch());
        (d.repository.listRuns as any).mockResolvedValueOnce([runRow]);
        return JSON.parse(await (await handleListWatchRuns({ id: 'w1', limit: null, principal }, d)).text()).runs[0].values;
      };
      expect(await read(viewer('AGENT_WATCHES'))).toBeNull();
      expect((await read(viewer('AGENT_WATCHES', 'PAGES'))).alerted[0].entityLabel).toBe('Landing');
    });
  });
});
