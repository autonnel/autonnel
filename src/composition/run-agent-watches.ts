import { getCache } from '@/lib/adapters/cache';
import { getAgentAccess } from '@/lib/agent-access/config';
import { checkTokenBudget } from '@/lib/agent/budget';
import { makeGoalRepository } from '@/lib/agent/goals/repository';
import { resumePausedGoals, runGoalReview, runGoalReviewSweep, type GoalReviewDeps } from '@/lib/agent/goals/review';
import { COVERAGE_DAYS, COVERAGE_MIN_VISITS, refreshUncoveredPages, SuggestionRepository } from '@/lib/agent/goals/suggestions';
import { triggerGoalReview } from '@/lib/agent/goals/triggers';
import { runAgentLoop } from '@/lib/agent/loop';
import { resolveAgentModel } from '@/lib/agent/model';
import { makeAgentRepository } from '@/lib/agent/repository';
import { knownAgentToolNames } from '@/lib/agent/tool-names';
import { buildAgentTools } from '@/lib/agent/tools';
import { defaultWatchLlm, siteDay } from '@/lib/agent/watches/default-llm';
import { makeWatchRepository, type WatchRepository } from '@/lib/agent/watches/repository';
import { runWatch, OBSERVE_TIMEOUT_MS, type WatchRunDeps } from '@/lib/agent/watches/runner';
import { deliverWatchNotification, WATCH_NOTIFY_PURPOSE } from '@/lib/agent/watches/notify';
import { makeWatchKeyRepository } from '@/lib/agent/watches/keys';
import { cachedEventTriggers } from '@/lib/agent/watches/event-index';
import { recordAudit } from '@/lib/audit/record';
import { makeAuditEventSource } from '@/lib/audit/repository';
import type { WatchOutcome, WatchRunView, WatchView } from '@/lib/agent/watches/types';
import { getNotificationsRoutes, getSiteTimezone } from '@/lib/config/keys';
import { getBasePrisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';
import { resolveVisibleFunnels } from '@/lib/policy/visible-funnels';
import { dispatchToChannel } from '@/lib/services/notification-dispatcher';
import { loadAgentMemory, loadWatchMemory } from '@/lib/agent/memory/context';
import { getPersonalChannel, getPersonalChannels, toDeliveryChannel, type PersonalChannel } from '@/lib/notifications/personal-channel';
import { getCurrentTenantId, runWithActor, runWithContext } from '@/lib/tenant/context';
import type { Principal } from '@/modules/shared-kernel/principal';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { resolveIdentityDeps } from './identity-deps';
import { makeIdentity } from './make-identity';
import { sendAdHocEmail } from './make-messaging';
import { liveCoveragePages } from './mcp/tools/page-structure';
import { runMemoryUpkeep } from './agent-memory-upkeep';

const log = createLogger('AgentWatches');

// Two at a time: each watch fans out analytics queries and the Workers pg pool holds 5 connections.
export const WATCH_CONCURRENCY = 2;

export const WATCH_SWEEP = {
  maxWatches: 50,
  concurrency: WATCH_CONCURRENCY,
  lockMs: 10 * 60_000,
  claimBudgetMs: 60_000,
  toolTimeoutMs: OBSERVE_TIMEOUT_MS,
};

const ADMIN_ROLE_NAME = 'Admin';

export async function ownerPrincipal(userId: string, tenantId: string): Promise<Principal | null> {
  return makeIdentity(resolveIdentityDeps()).authentication.principalForUser(userId, tenantId);
}

// Account emails can be placeholders from the sign-in provider, so people are reached only through the method they set.
async function ownerChannel(userId: string): Promise<PersonalChannel | null> {
  const user = await getBasePrisma().user.findUnique({ where: { id: userId }, select: { status: true } });
  return user && user.status === 'active' ? getPersonalChannel(userId) : null;
}

export async function listTenantAdminIds(tenantId: string): Promise<string[]> {
  const db = getBasePrisma();
  const role = await db.role.findFirst({ where: { tenantId, isSystem: true, name: ADMIN_ROLE_NAME }, select: { id: true } });
  if (!role) return [];
  const members = await db.membership.findMany({
    where: { tenantId, status: 'active', roleIds: { has: role.id } },
    select: { userId: true },
  });
  if (members.length === 0) return [];
  const users = await db.user.findMany({
    where: { id: { in: members.map((m: { userId: string }) => m.userId) }, status: 'active' },
    select: { id: true },
  });
  return users.map((u: { id: string }) => u.id);
}

export const BUDGET_NOTICE_TTL_SECONDS = 26 * 60 * 60;
export const BUDGET_NOTICE_SUBJECT = '[Autonnel] Daily AI allowance used up';
export const BUDGET_NOTICE_BODY =
  "The assistant's daily AI allowance is used up. AI-judged watches are skipped until it resets tomorrow; rule watches keep running.";

const budgetNoticeKey = (tenantId: string, day: string) => `agent:budget-notice:${tenantId}:${day}`;

const ATTEMPTS_TTL_SECONDS = 60 * 60;
const attemptsKey = (watchId: string) => `agent:watch-attempts:${watchId}`;

// Best effort: the cap also counts run rows, so a lost cache entry only loosens it.
export const watchAttemptLog = {
  async since(watchId: string, since: Date): Promise<Date[]> {
    try {
      const list = (await getCache().get<number[]>(attemptsKey(watchId))) ?? [];
      return list.filter((ms) => ms > since.getTime()).map((ms) => new Date(ms));
    } catch (error) {
      log.warn('watch attempts not read', { watchId, error });
      return [];
    }
  },
  async record(watchId: string, at: Date): Promise<void> {
    try {
      const cutoff = at.getTime() - ATTEMPTS_TTL_SECONDS * 1000;
      const list = ((await getCache().get<number[]>(attemptsKey(watchId))) ?? []).filter((ms) => ms > cutoff);
      await getCache().set(attemptsKey(watchId), [...list, at.getTime()], ATTEMPTS_TTL_SECONDS);
    } catch (error) {
      log.warn('watch attempt not recorded', { watchId, error });
    }
  },
};

export function makeWatchRunDeps(
  repository: WatchRepository,
  tenantId: string = getCurrentTenantId(),
  options: { deadline?: number } = {},
): WatchRunDeps {
  const send = (input: { to: string; subject: string; html: string; text: string }) => sendAdHocEmail(input);
  const budgetNotices = new Map<string, Promise<void>>();
  const notifyAdmins: WatchRunDeps['notifyAdmins'] = async (subject, body) => {
    try {
      const ids = await listTenantAdminIds(tenantId);
      const channels = await getPersonalChannels(ids);
      if (channels.size < ids.length) log.warn('watch admin notice: admins without a notification method skipped', { skipped: ids.length - channels.size });
      for (const channel of channels.values()) {
        const res = await dispatchToChannel(toDeliveryChannel(channel), { tenantId, purpose: WATCH_NOTIFY_PURPOSE, subject, body }, send);
        if (res.status === 'failed') log.warn('watch admin notice failed', { error: res.error });
      }
    } catch (error) {
      log.error('watch admin notice failed', { error });
    }
  };
  return {
    repository,
    tenantId,
    toolTimeoutMs: WATCH_SWEEP.toolTimeoutMs,
    ...(options.deadline !== undefined ? { deadline: options.deadline } : {}),
    principalFor: (userId) => ownerPrincipal(userId, tenantId),
    toolsFor: (principal) =>
      runWithContext({ tenantId, principal }, async () =>
        buildAgentTools({ principal, visible: await resolveVisibleFunnels({ id: principal.userId }), locals: {}, watchTools: false }),
      ),
    notify: async (watch, kind, detail) =>
      deliverWatchNotification(watch, kind, detail, {
        tenantId,
        ownerChannel: await ownerChannel(watch.ownerId),
        routes: (await getNotificationsRoutes()) ?? [],
        send,
      }),
    notifyAdmins,
    memory: async (watch) => {
      const principal = await ownerPrincipal(watch.ownerId, tenantId);
      if (!principal) return undefined;
      return runWithContext({ tenantId, principal }, async () =>
        loadWatchMemory({
          principal,
          visible: await resolveVisibleFunnels({ id: principal.userId }),
          taskScopes: [{ type: 'watch', id: watch.id }, ...(watch.goalId ? [{ type: 'goal' as const, id: watch.goalId }] : [])],
        }),
      );
    },
    events: {
      source: {
        read: (q) => makeAuditEventSource().read(q),
        hasAfter: (q) => makeAuditEventSource().hasAfter(q),
        latestSeq: (id) => makeAuditEventSource().latestSeq(id),
      },
      keys: { get: (watchId, keys) => makeWatchKeyRepository().get(watchId, keys) },
      repository,
      visibleFor: (principal) => runWithContext({ tenantId, principal }, () => resolveVisibleFunnels({ id: principal.userId })),
      attempts: watchAttemptLog,
    },
    collections: {
      keys: { get: (watchId, keys) => makeWatchKeyRepository().get(watchId, keys) },
      repository,
      attempts: watchAttemptLog,
      notifyOwner: async (watch, subject, body) => {
        const channel = await ownerChannel(watch.ownerId);
        if (!channel) return;
        const res = await dispatchToChannel(toDeliveryChannel(channel), { tenantId, purpose: WATCH_NOTIFY_PURPOSE, subject, body }, send);
        if (res.status === 'failed') log.warn('watch owner notice failed', { watchId: watch.id, error: res.error });
      },
    },
    llm: defaultWatchLlm(),
    afterRun: (watch, run, now) =>
      triggerGoalReview(watch, run, {
        getWatch: (id) => repository.get(id),
        alertRunsSince: (goalId, since) => repository.alertRunsSince(goalId, since),
        markReviewDue: (goalId, reason, at, day) => makeGoalRepository().markReviewDue(goalId, reason, at, day),
        siteTimezone: getSiteTimezone,
      }, now),
    notifyBudgetExhausted: async () => {
      const key = budgetNoticeKey(tenantId, await siteDay());
      // KV has no set-if-absent, so runs of the same sweep also share one attempt per key.
      let attempt = budgetNotices.get(key);
      if (!attempt) {
        attempt = (async () => {
          if (await getCache().acquireLock(key, BUDGET_NOTICE_TTL_SECONDS)) await notifyAdmins(BUDGET_NOTICE_SUBJECT, BUDGET_NOTICE_BODY);
        })();
        budgetNotices.set(key, attempt);
      }
      await attempt;
    },
  };
}

export interface WatchSweepDeps {
  repository: Pick<WatchRepository, 'claimDue'>;
  run(watch: WatchView, now: Date): Promise<WatchRunView | null>;
  clock(): number;
  // Marks event watches with unread matching audit rows due; returns how many it marked.
  catchUp?(now: Date): Promise<number>;
}

export interface WatchSweepOptions {
  // Only these watches (the immediate event dispatch); no catch-up.
  ids?: string[];
  claimBudgetMs?: number;
  lockMs?: number;
  // Epoch ms: no claim starts after it.
  deadline?: number;
}

// Catches what the immediate dispatch missed: a failed or lost dispatch, a run that read inside the lag window,
// a mark that a finishing run overwrote. Costs one cache read for a tenant without event watches.
export async function catchUpEventWatches(
  repository: Pick<WatchRepository, 'eventTriggers' | 'pendingEventWatchIds' | 'markDue'>,
  tenantId: string,
  now: Date,
): Promise<number> {
  const triggers = await cachedEventTriggers(tenantId, () => repository.eventTriggers());
  if (triggers.length === 0) return 0;
  const pending = await repository.pendingEventWatchIds(tenantId, triggers);
  return repository.markDue(pending, now);
}

export function makeWatchSweepDeps(tenantId: string = getCurrentTenantId(), options: { deadline?: number } = {}): WatchSweepDeps {
  const repository = makeWatchRepository();
  const runDeps = makeWatchRunDeps(repository, tenantId, options);
  return {
    repository,
    run: (watch, now) => runWatch(watch, runDeps, now),
    clock: Date.now,
    catchUp: (now) => catchUpEventWatches(repository, tenantId, now),
  };
}

const emptyOutcomes = (): Record<WatchOutcome, number> => ({ ok: 0, alert: 0, recovered: 0, error: 0, skipped: 0, paused: 0 });

export async function runAgentWatchesSweep(
  deps: WatchSweepDeps = makeWatchSweepDeps(),
  now: Date = new Date(deps.clock()),
  options: WatchSweepOptions = {},
): Promise<{ claimed: number; ran: number; outcomes: Record<WatchOutcome, number>; markedDue: number }> {
  const start = now.getTime();
  const elapsed = () => deps.clock() - start;
  const budget = options.claimBudgetMs ?? WATCH_SWEEP.claimBudgetMs;
  const outcomes = emptyOutcomes();
  let claimed = 0;
  let ran = 0;
  let markedDue = 0;

  if (!options.ids && deps.catchUp) {
    try {
      markedDue = await deps.catchUp(now);
    } catch (error) {
      log.error('event watch catch-up failed', { error });
    }
  }

  const beforeDeadline = () => options.deadline === undefined || deps.clock() < options.deadline;
  while (claimed < WATCH_SWEEP.maxWatches && elapsed() < budget && beforeDeadline()) {
    const limit = Math.min(WATCH_SWEEP.concurrency, WATCH_SWEEP.maxWatches - claimed);
    const batch = await deps.repository.claimDue(new Date(start + elapsed()), limit, options.lockMs ?? WATCH_SWEEP.lockMs, options.ids);
    if (batch.length === 0) break;
    claimed += batch.length;
    await Promise.all(
      batch.map(async (watch) => {
        try {
          const run = await runWithActor({ kind: 'watch', userId: watch.ownerId }, () => deps.run(watch, new Date(start + elapsed())));
          if (!run) return;
          ran++;
          outcomes[run.outcome]++;
        } catch (error) {
          log.error('watch run failed', { watchId: watch.id, error });
        }
      }),
    );
  }
  return { claimed, ran, outcomes, markedDue };
}

export function makeGoalReviewDeps(tenantId: string = getCurrentTenantId()): GoalReviewDeps {
  return {
    tenantId,
    goals: {
      finishReview: (id, patch) => makeGoalRepository().finishReview(id, patch),
      setStatus: (id, status) => makeGoalRepository().setStatus(id, status),
      setConversation: (id, conversationId) => makeGoalRepository().setConversation(id, conversationId),
    },
    goalWatches: (goalId) => makeWatchRepository().list({ goalId }),
    recentRuns: (watchId, limit) => makeWatchRepository().listRuns(watchId, limit),
    agent: makeAgentRepository,
    principalFor: (userId) => ownerPrincipal(userId, tenantId),
    visibleFunnels: (principal) => resolveVisibleFunnels({ id: principal.userId }),
    buildTools: ({ principal, visible, conversationId }) =>
      buildAgentTools({ principal, visible, locals: {}, conversationId, watchTools: true, memoryWrites: false }),
    resolveModel: resolveAgentModel,
    tokenBudget: (input) => checkTokenBudget({ ...input, usedPlatformTokens: () => makeAgentRepository().platformTokensOn(input.day) }),
    siteTimezone: getSiteTimezone,
    operatorInstructions: async () => (await getAgentAccess(knownAgentToolNames())).instructions,
    memory: loadAgentMemory,
    runLoop: runAgentLoop,
    recordAudit,
  };
}

// Reviews, suggestions and memory upkeep get this much from when the agent sweep starts. Earlier sweeps in a
// production tick can take several minutes, so it is not counted from the tick start; the hard limit keeps the
// whole tick inside the 15-minute Cron Trigger wall time.
export const AGENT_TICK_BUDGET_MS = 4 * 60_000;
export const AGENT_TICK_HARD_LIMIT_MS = 13 * 60_000;

const SUGGESTION_DAY_TTL_SECONDS = 26 * 60 * 60;

// Without the cache the tick skips the suggestion, so an all-covered tenant is not recomputed every tick.
export async function claimSuggestionDay(tenantId: string, day: string): Promise<boolean> {
  try {
    return await getCache().acquireLock(`agent:suggestions:uncovered:${tenantId}:${day}`, SUGGESTION_DAY_TTL_SECONDS);
  } catch (error) {
    log.warn('suggestion day not claimed', { error });
    return false;
  }
}

export function refreshSuggestions(tenantId: string = getCurrentTenantId()) {
  return refreshUncoveredPages({
    store: new SuggestionRepository(getTenantPrisma(), tenantId),
    day: siteDay,
    claimDay: (day) => claimSuggestionDay(tenantId, day),
    livePages: () => liveCoveragePages({ days: COVERAGE_DAYS, minVisits: COVERAGE_MIN_VISITS }),
    watches: () => makeWatchRepository().list(),
    visibleFor: (ownerId) => resolveVisibleFunnels({ id: ownerId }),
  });
}

type SweepResult = Awaited<ReturnType<typeof runAgentWatchesSweep>>;

interface TickDeps {
  watches(): Promise<SweepResult>;
  reviews(deadline: number): Promise<{ reviewed: number }>;
  suggestions?(): Promise<{ ran: boolean; count: number }>;
  memory?(deadline: number): Promise<{ ran: number; skipped: number }>;
}

export async function runAgentWatchesTick(
  options: { startedAt?: number } = {},
  deps: TickDeps = {
    watches: () => runAgentWatchesSweep(),
    reviews: (deadline) => {
      const goals = makeGoalRepository();
      const reviewDeps = makeGoalReviewDeps();
      return runGoalReviewSweep(
        {
          claimDueReview: (now) => goals.claimDueReview(now),
          review: (goal, now) => runGoalReview(goal, reviewDeps, now),
          clock: Date.now,
          resumePaused: (now) =>
            resumePausedGoals(
              {
                paused: (at, limit) => goals.pausedForAccessCheck(at, limit),
                principalFor: reviewDeps.principalFor,
                resume: (id, at) => goals.resume(id, at),
                deferAccessCheck: (id, until) => goals.deferAccessCheck(id, until),
                recordAudit,
              },
              now,
            ),
        },
        { deadline },
      );
    },
    suggestions: () => refreshSuggestions(),
    memory: (deadline) => runMemoryUpkeep(deadline, (userId) => ownerPrincipal(userId, getCurrentTenantId())),
  },
): Promise<SweepResult & { reviewed: number; suggested: number; memoryPasses: number }> {
  const now = Date.now();
  const deadline = Math.min(now + AGENT_TICK_BUDGET_MS, (options.startedAt ?? now) + AGENT_TICK_HARD_LIMIT_MS);
  let swept: SweepResult = { claimed: 0, ran: 0, outcomes: emptyOutcomes(), markedDue: 0 };
  try {
    swept = await deps.watches();
  } catch (error) {
    log.error('watch sweep failed', { error });
  }
  let reviewed = 0;
  try {
    ({ reviewed } = await deps.reviews(deadline));
  } catch (error) {
    log.error('goal review sweep failed', { error });
  }
  let suggested = 0;
  if (deps.suggestions && Date.now() < deadline) {
    try {
      const res = await deps.suggestions();
      if (res.ran) suggested = res.count;
    } catch (error) {
      log.warn('uncovered pages suggestion failed', { error });
    }
  }
  let memoryPasses = 0;
  if (deps.memory && Date.now() < deadline) {
    try {
      ({ ran: memoryPasses } = await deps.memory(deadline));
    } catch (error) {
      log.warn('memory pass failed', { error });
    }
  }
  return { ...swept, reviewed, suggested, memoryPasses };
}
