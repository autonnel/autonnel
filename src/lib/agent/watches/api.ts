import { z } from 'zod';
import type { VisibleFunnels } from '@/lib/plugins/types';
import type { Principal } from '@/modules/shared-kernel/principal';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';
import type { GoalReviewState, GoalStatus, GoalView } from '../goals/repository';
import { canReadWatchData, mayReadGoalNote, presentRun } from './access';
import { nextRun } from './schedule';
import { describeJudge, describeTrigger, isEventWatch, type WatchChannel, type WatchSpec } from './spec';
import type { WatchRepository } from './repository';
import type { NotifyResult, WatchManager, WatchRunView, WatchState } from './types';

export const NO_RUN_IN_WINDOW = 'This schedule has no run in the next 31 days.';
const RUNS_DEFAULT = 20;
const RUNS_MAX = 50;

export interface WatchWire {
  id: string;
  name: string;
  sentence: string;
  state: WatchState;
  pausedReason: string | null;
  consecutiveErrors: number;
  // Null for event watches, which have `trigger` instead.
  cron: string | null;
  timezone: string | null;
  trigger: string | null;
  // Event watches: entities whose last matching change alerted and are still within the cooldown.
  // Collection watches: items failing as of their last check.
  alertingKeys: number | null;
  // True when the spec has forEach.
  collection: boolean;
  // Collection watches: items in the collection at the last run (0 before the first run).
  collectionItems: number | null;
  nextRunAt: string;
  lastRunAt: string | null;
  channels: string[];
  ownerName: string | null;
  tier: WatchSpec['judge']['tier'];
  reading: string;
  goalId: string | null;
  managedBy: WatchManager | null;
}

export interface GoalWire {
  id: string;
  text: string;
  ownerName: string | null;
  status: GoalStatus;
  // Only for the owner: conversations are private to their user.
  conversationId: string | null;
  reviewState: GoalReviewState;
  lastReviewAt: string | null;
  lastReviewNote: string | null;
  // The viewer owns the goal or has Settings: Agent.
  canDelete: boolean;
}

export interface WatchRunWire {
  id: string;
  startedAt: string;
  ms: number;
  outcome: WatchRunView['outcome'];
  values: unknown | null;
  error: string | null;
  notified: NotifyResult[] | null;
}

export interface WatchUser {
  id: string;
  name: string | null;
  email: string;
}

export interface WatchesApiDeps {
  repository: Pick<WatchRepository, 'list' | 'get' | 'listRuns' | 'remove' | 'update'>;
  users: (ids: string[]) => Promise<WatchUser[]>;
  pairingNames: () => Promise<Map<string, string>>;
  now: () => Date;
  visibleFunnels: (userId: string) => Promise<VisibleFunnels>;
  latestAuditSeq: () => Promise<bigint>;
  alertingKeys: (watchIds: string[]) => Promise<Map<string, number>>;
  goals: () => Promise<GoalView[]>;
}

const SETTINGS_AGENT = toFeatureKey('SETTINGS_AGENT');

export const mayDeleteGoal = (goal: Pick<GoalView, 'ownerId'>, principal: Principal) =>
  goal.ownerId === principal.userId || principal.permissions.has(SETTINGS_AGENT);

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return 'invalid url';
  }
};

export function describeChannel(channel: WatchChannel, pairings: Map<string, string>): string {
  switch (channel.type) {
    case 'me':
      return "Owner's notification method";
    case 'pairing':
      return `Pairing: ${pairings.get(channel.pairingId) ?? channel.pairingId}`;
    case 'email':
      return `Email (${channel.recipients.length} recipient${channel.recipients.length === 1 ? '' : 's'})`;
    case 'slack':
      return `Slack (${hostOf(channel.webhookUrl)})`;
    case 'webhook':
      return `Webhook (${hostOf(channel.url)})`;
    case 'feishu':
      return 'Feishu bot';
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const userLabel = (u: WatchUser) => u.name?.trim() || u.email;

export async function handleListWatches(deps: WatchesApiDeps, viewer?: Principal): Promise<Response> {
  const [watches, goals] = await Promise.all([deps.repository.list(), deps.goals()]);
  const keyed = (w: (typeof watches)[number]) => isEventWatch(w.spec) || !!w.spec.forEach;
  const eventIds = watches.filter(keyed).map((w) => w.id);
  const [users, pairings, alerting] = await Promise.all([
    deps.users([...new Set([...watches.map((w) => w.ownerId), ...goals.map((g) => g.ownerId)])]),
    deps.pairingNames(),
    eventIds.length ? deps.alertingKeys(eventIds) : new Map<string, number>(),
  ]);
  const owners = new Map(users.map((u) => [u.id, userLabel(u)]));
  const viewerVisible = viewer && goals.some((g) => g.ownerId !== viewer.userId) ? await deps.visibleFunnels(viewer.userId) : null;
  const mayReadNote = (g: GoalView) =>
    !!viewer && mayReadGoalNote(g, watches, viewer, viewerVisible ?? { all: false, funnelIds: [] });
  const wire: WatchWire[] = watches.map((w) => ({
    id: w.id,
    name: w.name,
    sentence: w.sentence,
    state: w.state,
    pausedReason: w.pausedReason,
    consecutiveErrors: w.consecutiveErrors,
    cron: w.spec.schedule?.cron ?? null,
    timezone: w.spec.schedule?.timezone ?? null,
    trigger: describeTrigger(w.spec) || null,
    alertingKeys: keyed(w) ? (alerting.get(w.id) ?? 0) : null,
    collection: !!w.spec.forEach,
    collectionItems: w.spec.forEach ? (w.foreachState?.total ?? 0) : null,
    nextRunAt: w.nextRunAt,
    lastRunAt: w.lastRunAt,
    channels: w.spec.notify.channels.map((c) => describeChannel(c, pairings)),
    ownerName: owners.get(w.ownerId) ?? null,
    tier: w.spec.judge.tier,
    reading: describeJudge(w.spec),
    goalId: w.goalId,
    managedBy: w.managedBy,
  }));
  const goalWire: GoalWire[] = goals.map((g) => ({
    id: g.id,
    text: g.text,
    ownerName: owners.get(g.ownerId) ?? null,
    status: g.status,
    conversationId: viewer && g.ownerId === viewer.userId ? g.conversationId : null,
    reviewState: g.reviewState,
    lastReviewAt: g.lastReviewAt,
    lastReviewNote: mayReadNote(g) ? g.lastReviewNote : null,
    canDelete: viewer ? mayDeleteGoal(g, viewer) : false,
  }));
  return json({ watches: wire, goals: goalWire });
}

const patchSchema = z.object({ paused: z.boolean() });

export async function handlePatchWatch(input: { id: string; body: unknown; userId: string }, deps: WatchesApiDeps): Promise<Response> {
  const parsed = patchSchema.safeParse(input.body);
  if (!parsed.success) return json({ error: 'paused must be a boolean.' }, 400);
  const watch = await deps.repository.get(input.id);
  if (!watch) return json({ error: 'Watch not found.' }, 404);

  const unchanged = () => json({ id: watch.id, state: watch.state, pausedReason: watch.pausedReason, nextRunAt: watch.nextRunAt });
  if (parsed.data.paused === (watch.state === 'paused')) return unchanged();

  let patch: Parameters<WatchesApiDeps['repository']['update']>[1];
  if (parsed.data.paused) {
    const [user] = await deps.users([input.userId]);
    patch = { state: 'paused' as const, pausedReason: `Paused by ${user ? userLabel(user) : 'a user'}` };
  } else {
    const schedule = watch.spec.schedule;
    const next = schedule ? nextRun(schedule.cron, schedule.timezone, deps.now()) : deps.now();
    if (!next) return json({ error: NO_RUN_IN_WINDOW }, 400);
    // An event watch resumes from now: changes made while it was paused never alert.
    const cursor = isEventWatch(watch.spec) ? { eventCursor: await deps.latestAuditSeq() } : {};
    patch = { state: 'ok' as const, consecutiveErrors: 0, pausedReason: null, nextRunAt: next, ...cursor };
  }
  const updated = await deps.repository.update(watch.id, patch);
  if (!updated) return json({ error: 'Watch not found.' }, 404);
  return json({ id: updated.id, state: updated.state, pausedReason: updated.pausedReason, nextRunAt: updated.nextRunAt });
}

export async function handleDeleteWatch(id: string, deps: WatchesApiDeps): Promise<Response> {
  if (!(await deps.repository.remove(id))) return json({ error: 'Watch not found.' }, 404);
  return json({ deleted: id });
}

export async function handleListWatchRuns(
  input: { id: string; limit: string | null; principal: Principal },
  deps: WatchesApiDeps,
): Promise<Response> {
  const watch = await deps.repository.get(input.id);
  if (!watch) return json({ error: 'Watch not found.' }, 404);
  const mayRead = canReadWatchData(watch.spec, input.principal, await deps.visibleFunnels(input.principal.userId));
  const n = Number(input.limit);
  const limit = Number.isInteger(n) && n >= 1 ? Math.min(n, RUNS_MAX) : RUNS_DEFAULT;
  const runs = await deps.repository.listRuns(input.id, limit);
  const wire: WatchRunWire[] = runs.map((r) =>
    presentRun({ id: r.id, startedAt: r.startedAt, ms: r.ms, outcome: r.outcome, values: r.values, error: r.error, notified: r.notified }, mayRead),
  );
  return json({ runs: wire });
}
