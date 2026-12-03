import { z } from 'zod';
import { getNotificationsRoutes, getSiteTimezone } from '@/lib/config/keys';
import { getBasePrisma } from '@/lib/db';
import { featureForAction, isCoalescingAction, knownActions } from '@/lib/audit/actions';
import { makeAuditEventSource, makeAuditRepository } from '@/lib/audit/repository';
import type { AuditEntryView } from '@/lib/audit/types';
import { getCurrentTenantId } from '@/lib/tenant/context';
import type { NotificationPairing } from '@/lib/services/notification-routing-types';
import { toFeatureKey } from '@/modules/shared-kernel/feature-key';
import type { Principal } from '@/modules/shared-kernel/principal';
import { BUDGET_EXHAUSTED_RUN, DEFAULT_WATCH_LIMIT, getAgentBudget } from '../budget';
import { ToolAccessError, type AgentTool } from '../loop';
import { GOAL_LIMIT, GOAL_TEXT_MAX, GoalLimitError, type GoalRepository, type GoalView } from '../goals/repository';
import { parseArgs } from '../proposals';
import type { ActionPreview } from '../types';
import type { VisibleFunnels } from '@/lib/plugins/types';
import { canReadWatchData, mayReadGoalNote, presentRun } from './access';
import {
  backtestSummary,
  cachedBacktest,
  historyQuery,
  judgeAt,
  NO_AI_BACKTEST_NOTE,
  NO_FOREACH_BACKTEST_NOTE,
  observeAt,
  sampleTooSmall,
  type Call,
  type EventHistory,
} from './backtest';
import { collectionItems, collectionList, COVERAGE_RUNS_MAX, notAList } from './foreach-runner';
import { resolveWatchArgs } from './macros';
import { JUDGE_FAILED, NO_MODEL_ERROR, type WatchLlm } from './llm-judge';
import { resolveChannels } from './notify';
import { hasRedactedValue, redactAiText, REDACTED_VALUE, redactWatchSpec, restoreRedactedChannels } from './redact';
import type { WatchPatch, WatchRepository } from './repository';
import type { RuleValue } from './rule';
import { localParts, nextRun } from './schedule';
import {
  describeForEach,
  channelKey,
  describeJudge,
  describeTrigger,
  EVENT_ROOT,
  FOREACH_AI_LIMIT_MAX,
  FOREACH_LIMIT_MAX,
  forEachLimit,
  ITEM_ROOT,
  isEventWatch,
  validateWatchSpec,
  watchTimezone,
  withEventTimezone,
  type EventWatchSpec,
  type WatchSpec,
} from './spec';
import type { WatchView } from './types';
import { getPersonalChannel, PERSONAL_CHANNEL_PAGE, type PersonalChannel } from '@/lib/notifications/personal-channel';

export const MAX_WATCHES = DEFAULT_WATCH_LIMIT;
export const RUNS_LIMIT_MAX = 50;
export const USER_PAUSED = 'Paused by a user.';
export const DRY_RUN_STEP_MS = 20_000;
export const PREVIEW_BACKTEST_MS = 15_000;
// Items a draft tries from a collection: tier A rules, and one for a tier B question.
export const DRY_RUN_ITEMS = 3;
const NOTIFICATIONS_FEATURE = toFeatureKey('SETTINGS_NOTIFICATIONS');
export const NO_MY_CHANNEL = `You have not set a notification method, so { type: 'me' } has nowhere to go. Ask the user to choose one (email, Feishu bot or Slack) at ${PERSONAL_CHANNEL_PAGE} and tell you when it is done; do not save the watch before that.`;
const SETTINGS_AGENT_FEATURE = toFeatureKey('SETTINGS_AGENT');
export const GOAL_WATCHES_MAX = 6;

export interface WatchUser {
  id: string;
  name: string | null;
  email: string;
}

type WatchRepositoryPort = Pick<WatchRepository, 'count' | 'create' | 'get' | 'list' | 'listRuns' | 'remove'> & {
  update(id: string, patch: Partial<WatchPatch> & { consecutiveErrors?: number }): Promise<WatchView | null>;
};

type GoalRepositoryPort = Pick<GoalRepository, 'create' | 'get' | 'list'>;

export interface WatchToolsContext {
  principal: Principal;
  visible: VisibleFunnels;
  readTools: AgentTool[];
  // A factory: on Workers the request's DB client is gone once the chat stream starts.
  repository: () => WatchRepositoryPort;
  linkOrigin: string | null;
  now: () => Date;
  pairings?: () => Promise<NotificationPairing[]>;
  personalChannel?: (userId: string) => Promise<PersonalChannel | null>;
  users?: (ids: string[]) => Promise<WatchUser[]>;
  budget?: () => Promise<{ watchLimit: number; minWatchIntervalMinutes: number }>;
  siteTimezone?: () => Promise<string>;
  // The newest audit seq: an event watch starts there, so history never alerts.
  latestAuditSeq?: () => Promise<bigint>;
  // Audit entries the caller may read, newest first: event watch drafts and backtests replay them.
  auditHistory?: EventHistory;
  llm?: WatchLlm;
  goals?: () => GoalRepositoryPort;
  // The conversation the tools run in: a goal remembers where it was proposed.
  conversationId?: () => string | null;
}

const findUsers = (ids: string[]): Promise<WatchUser[]> =>
  getBasePrisma().user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } });

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const SCHEDULE_GUIDE = [
  'spec format (JSON):',
  '{ schedule: { cron, timezone } or trigger: { events: { actions, entityType?, entityIds?, timezone? } }, observe: [{ id, tool, args }], judge, notify: { channels, message?, explain? }, cooldownMinutes? }.',
  'judge is one of three tiers; choose the lowest tier that expresses the request.',
  'Tier A { tier: "A", rule, minSample? }: a fixed rule over the observed values, no AI; runs may be 5 minutes apart and it can be backtested.',
  'Tier B { tier: "B", question, observeIds, minSample? }: the AI answers question (up to 500 characters) from the observe results named in observeIds; runs at least 1 hour apart.',
  'Tier C { tier: "C", task }: the AI investigates task (up to 1000 characters) with your read tools; observe may be empty; runs at least 6 hours apart.',
  'Tiers B and C spend the store\'s daily AI allowance on every run, are skipped while it is used up, and have no backtest.',
  'schedule.cron is a 5-field cron (minute hour day month weekday) evaluated in schedule.timezone (IANA name); the tier sets how close runs may be, and the store may require a longer gap.',
  'observe: 1 to 5 read tool calls (0 to 5 for tier C and for event watches); id is lowercase letters, digits and _ (starting with a letter) and names the result. args are the tool\'s own arguments.',
  'Date macros in args: "$today" or "$today-N" / "$today+N" become YYYY-MM-DD in the watch timezone at run time.',
  'Prefer complete days ($today-1) or rates over a partial today: today\'s counts are always low early in the day.',
  'To watch that a store URL loads or redirects where it should, observe probe_url ({ url, as?, expect? }) and write tier A rules on p.status (final HTTP status, 0 when there was no response: request failed or more than 5 hops) and p.failedChecks (number of expect checks that failed), e.g. { or: [{ cmp: "==", left: { path: "p.status" }, right: { num: 0 } }, { cmp: ">", left: { path: "p.failedChecks" }, right: { num: 0 } }] }. probe_url has no backtest.',
  'judge.rule grammar (tier A). Expressions: { num: 5 }, { path: "m.total.paid" } (dot path into observe results, starting with an observe id), { count: "d.items" } (array length), { op: "+"|"-"|"*"|"/", args: [expr, expr] }, { pct_change: [now, before] } (percent).',
  'Conditions: { cmp: ">"|">="|"<"|"<="|"=="|"!=", left: expr, right: expr }, { and: [cond...] }, { or: [cond...] }, { not: cond }, { contains: { path, text } }, { any: { path, where: cond } }, { all: { path, where: cond } }; inside where, paths start with "$." (the current item).',
  'A missing value makes the rule unknown and the run is skipped, not alerted. An AI that cannot decide also skips the run.',
  'judge.minSample { path, min } (min at least 1) skips the run while the sample is too small; tiers A and B require it when observing query_metric, for example { path: "m.total.lp1", min: 100 }.',
  'notify.channels (1 to 5): { type: \'me\' } (default: your own notification method from /account/notifications, never the sign-in email), { type: \'pairing\', pairingId } (a Settings → Notifications pairing), or literal channels { type: \'email\', recipients: [...] }, { type: \'slack\', webhookUrl } (https), { type: \'webhook\', url, secret? }, { type: \'feishu\', webhookUrl, secret? } (a Feishu or Lark custom bot); literal channels need the Settings: Notifications permission.',
  'notify.explain: true adds a short AI explanation to alerts and reminders (uses the AI allowance; sent without it when the allowance is used up).',
  'cooldownMinutes (5 to 10080, default 60) is how long a still-true rule waits before a reminder.',
].join(' ');

const FOREACH_GUIDE = [
  `Collections: a scheduled watch may add forEach { tool, args, key, limit? } to check every item of a list, for example every live page. tool is a read tool that returns an array or { items | rows | pages | entries | links: [...] }, re-read at every run, so new items are picked up without changing the watch; args are its arguments (date macros allowed); key names the item field that identifies an item (for example pageId).`,
  `Each run checks up to limit items (1 to ${FOREACH_LIMIT_MAX}, default ${FOREACH_LIMIT_MAX}; tiers B and C at most ${FOREACH_AI_LIMIT_MAX}, and each AI check spends the allowance) in key order, starting after the last item the previous run checked, so a larger list is covered over several runs; if a full pass needs more than ${COVERAGE_RUNS_MAX} runs the owner gets one coverage warning. Items that were not in the list at the previous run are checked first, within the same limit, so a link added by a page edit is checked at the next run.`,
  'Observe steps run once per item, and their args may use "$item.<field>" (the item\'s value; a field that is missing or not a scalar skips that step, which observes null). The judge reads the item at the root "item" and that item\'s observe results, so observe may be empty when the item holds what the rule needs. "item" cannot be an observe id.',
  'Alert state is kept per item: one message lists items that started failing (up to 20), reminders follow per item after cooldownMinutes, and items that pass again are listed as recovered. Items that leave the list stop alerting without a message, so for a guard prefer minVisits: 0 and a limit high enough that the list is not truncated. An alerting item whose $item field is now missing stops alerting the same way; an item the rule cannot decide for other reasons keeps alerting for at most one cooldown. forEach watches have no backtest and cannot use trigger.events. Item labels (name, title, url) are sent as they are to the channels.',
  'Example, "check every link on my live pages (CTAs and funnel next steps) still works": { schedule: { cron: "*/15 * * * *", timezone }, forEach: { tool: "list_live_links", args: { days: 3, minVisits: 0, limit: 500 }, key: "key" }, observe: [{ id: "p", tool: "probe_url", args: { url: "$item.url" } }], judge: { tier: "A", rule: { or: [{ cmp: "!=", left: { path: "p.status" }, right: { num: 200 } }, { cmp: ">", left: { path: "p.failedChecks" }, right: { num: 0 } }] } }, notify: { channels: [{ type: "me" }] } }. list_live_links flattens the next-step and internal links of every live page into items { key, pageId, pageName, pageUrl, url, kind }, so a CTA edited to a missing page on any live page alerts, naming the page and the link; pages published later join without changing the watch. A list tool returns at most its limit (list_live_links 300 by default, 500 at most): items past it are not checked, and the owner gets a coverage warning once when the list comes back truncated. A full pass takes about one run per 50 links, so above about 200 links split the watch by funnelId or host to keep each pass short enough that no coverage warning is sent. get_page_links ({ pageId }) lists the links of one page.',
  'Example, "check every page with traffic in the last 3 days still loads": forEach: { tool: "list_live_pages", args: { days: 3, minVisits: 1 }, key: "pageId" }, observe: [{ id: "p", tool: "probe_url", args: { url: "$item.url" } }], judge: { tier: "A", rule: { cmp: "!=", left: { path: "p.status" }, right: { num: 200 } } }.',
  'Example, "flag live pages with ad traffic whose funnel next step is missing": forEach: { tool: "list_live_pages", args: { days: 1, adOnly: true }, key: "pageId" }, observe: [{ id: "n", tool: "probe_url", args: { url: "$item.nextStepUrl" } }], judge: { tier: "A", rule: { cmp: "!=", left: { path: "n.status" }, right: { num: 200 } } } (pages without a next step skip n and are not judged). Keep one concern per watch: a rule that reads a skipped step is undecided for that item.',
  'Example, "tell me when ads send people to a missing page": { schedule: { cron: "*/5 * * * *", timezone }, forEach: { tool: "list_not_found_hits", args: { minutes: 60, adOnly: true }, key: "key" }, observe: [], judge: { tier: "A", rule: { cmp: ">", left: { path: "item.adHits" }, right: { num: 0 } } } }. Each host and path alerts once and recovers when it has had no ad hits for the window. get_postback_health reports postback delivery per platform for a plain (not forEach) watch.',
].join(' ');

const EVENT_FIELDS =
  'event.seq, event.occurredAt, event.action, event.entityType, event.entityId, event.entityLabel, event.summary, event.actorKind (session, rest, mcp, agent, watch, cron, cli, system), event.actorUserId, event.actorLabel, event.changes ([{ field, before, after }]), event.context.pages ([{ pageId, url, funnelId, visits3d, adVisits3d }]: the pages the change touched as they were just before it, with their visits in the last 3 days)';

function actionGroups(): string {
  const groups = new Map<string, string[]>();
  for (const action of knownActions()) {
    if (action === 'request' || isCoalescingAction(action)) continue;
    const parts = action.split('.');
    const group = parts[0] === 'plugin' ? `${parts[0]}.${parts[1]}` : parts[0]!;
    groups.set(group, [...(groups.get(group) ?? []), action]);
  }
  return [...groups]
    .map(([group, actions]) => `${group}.* (needs ${featureForAction(actions[0]!)}): ${actions.join(', ')}`)
    .join('; ');
}

// Built per call: plugin actions are registered at runtime.
function eventGuide(): string {
  return [
    'Event watches: instead of schedule, set trigger.events to run on changes recorded in the audit log.',
    `trigger.events.actions (1 to 20) are exact action names or a group wildcard such as "page.*"; you must hold the permission of every action. Actions by group: ${actionGroups()}; "request" (needs SETTINGS_AUDIT) is any other admin request. Draft saves (page.content_saved) cannot trigger a watch; use page.published.`,
    'trigger.events.entityType and entityIds (up to 50) narrow the trigger to some entities. trigger.events.timezone (IANA) is where date macros resolve; it defaults to the store timezone.',
    `The judge reads the matched change at the root "event": ${EVENT_FIELDS}. Each change is judged on its own, and judge.minSample applies per change.`,
    'Observe args may use $event macros that become the change\'s values: "$event.entityId", "$event.entityType", "$event.entityLabel", "$event.action", "$event.actorUserId", "$event.occurredAt", "$event.context.pages.0.pageId".',
    'Delay: a tier A event watch with at most 2 observe steps runs about 15 s after the change; others run within about 5 minutes, and tiers B and C at most 12 times an hour. One message lists the changes of a run (up to 20).',
    'cooldownMinutes applies per entity: another matching change to the same entity within it does not alert again. Changes made before the watch is saved, or while it is paused, never alert. Changes in funnels the owner cannot see are skipped.',
    'Example, "tell me when a page with traffic in the last 3 days is deleted, unpublished or re-slugged": { trigger: { events: { actions: ["page.deleted", "page.unpublished", "page.slug_changed"] } }, observe: [], judge: { tier: "A", rule: { cmp: ">", left: { path: "event.context.pages.0.visits3d" }, right: { num: 0 } } }, notify: { channels: [{ type: "me" }] } }.',
    'Example, "tell me when someone changes a role": { trigger: { events: { actions: ["role.*", "user.roles_changed"] } }, observe: [], judge: { tier: "A", rule: { contains: { path: "event.action", text: "role" } } }, notify: { channels: [{ type: "me" }] } } (a rule that is true for every matching change alerts on each one).',
  ].join(' ');
}

export const specGuide = (): string => `${SCHEDULE_GUIDE} ${FOREACH_GUIDE} ${eventGuide()}`;

export const NO_RECENT_CHANGE = 'Not run now: no change matched the trigger in the last 30 days.';

const draftShape = {
  name: z.string().trim().min(1).max(100),
  sentence: z.string().trim().min(1).max(500),
  spec: z.unknown(),
};
const draftSchema = z.object(draftShape);
const goalIdSchema = z.string().min(1).max(100);
const saveSchema = draftSchema.extend({ goalId: goalIdSchema.optional() });
const goalSchema = z.object({
  text: z.string().trim().min(1).max(GOAL_TEXT_MAX),
  watches: z.array(draftSchema).min(1).max(GOAL_WATCHES_MAX),
});
const updateSchema = z.object({
  id: z.string().min(1).max(100),
  name: draftShape.name.optional(),
  sentence: draftShape.sentence.optional(),
  spec: z.unknown().optional(),
});
const idSchema = z.object({ id: z.string().min(1).max(100) });
const pauseSchema = z.object({ id: z.string().min(1).max(100), paused: z.boolean() });
const runsSchema = z.object({ id: z.string().min(1).max(100), limit: z.number().int().min(1).max(RUNS_LIMIT_MAX).optional() });

type Checked =
  | { ok: true; spec: WatchSpec; reading: string; channels: string[] }
  | { ok: false; errors: string[]; spec?: WatchSpec; reading?: string; channels?: string[] };

const pad = (n: number) => String(n).padStart(2, '0');

function nextRuns(spec: WatchSpec, now: Date, count = 3): string[] {
  const out: string[] = [];
  const schedule = spec.schedule;
  if (!schedule) return out;
  let after = now;
  for (let i = 0; i < count; i++) {
    const next = nextRun(schedule.cron, schedule.timezone, after);
    if (!next) break;
    const p = localParts(next, schedule.timezone);
    out.push(`${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`);
    after = next;
  }
  return out;
}

export const C_DRAFT_NOTE = 'Not run now: a tier C watch runs its AI investigation only on schedule.';

type DryRun = {
  result: boolean | null;
  outcome: string;
  values: Record<string, RuleValue | boolean>;
  error?: string;
  note?: string;
  change?: TestedChange;
  // Collection watches: the first items, each tried like a run.
  items?: Array<{ key: string } & DryRun>;
};

interface TestedChange {
  seq: string;
  action: string;
  entityLabel: string | null;
  actor: string;
  occurredAt: string;
}

const testedChange = (entry: AuditEntryView): TestedChange => ({
  seq: entry.seq,
  action: entry.action,
  entityLabel: entry.entityLabel,
  actor: entry.actorLabel,
  occurredAt: entry.occurredAt,
});

const scheduleText = (spec: WatchSpec, now: Date) => {
  if (!spec.schedule) return describeTrigger(spec);
  const [first] = nextRuns(spec, now, 1);
  return `${spec.schedule.cron} (${spec.schedule.timezone})${first ? `, next ${first}` : ''}`;
};

export function watchAgentTools(ctx: WatchToolsContext): AgentTool[] {
  const readByName = new Map(ctx.readTools.filter((t) => t.kind === 'read').map((t) => [t.name, t]));
  const pairings = async () => (await (ctx.pairings ?? getNotificationsRoutes)()) ?? [];
  const myChannel = () => (ctx.personalChannel ?? getPersonalChannel)(ctx.principal.userId);
  const budget = () => (ctx.budget ?? getAgentBudget)();

  // Drafts may keep redacted values: they never notify.
  async function check(rawSpec: unknown, options: { draft?: boolean } = {}): Promise<Checked> {
    if (!options.draft && hasRedactedValue((rawSpec as { notify?: unknown } | null)?.notify)) {
      return {
        ok: false,
        errors: [`A channel holds ${REDACTED_VALUE}: copy channels from get_watch unchanged to keep their stored values, or give the full new value.`],
      };
    }
    const validated = validateWatchSpec(rawSpec, {
      minIntervalMinutes: (await budget()).minWatchIntervalMinutes,
      permissions: ctx.principal.permissions,
    });
    if (!validated.ok) return { ok: false, errors: validated.errors };
    const spec = validated.spec.trigger ? withEventTimezone(validated.spec, await (ctx.siteTimezone ?? getSiteTimezone)()) : validated.spec;
    const errors: string[] = [];
    for (const step of spec.observe) {
      if (!readByName.has(step.tool)) errors.push(`observe ${step.id}: ${step.tool} is not a read tool you can use.`);
    }
    if (spec.forEach && !readByName.has(spec.forEach.tool)) errors.push(`forEach: ${spec.forEach.tool} is not a read tool you can use.`);
    const routes = await pairings();
    const mine = spec.notify.channels.some((c) => c.type === 'me') ? await myChannel() : null;
    if (spec.notify.channels.some((c) => c.type === 'me') && !mine) errors.push(NO_MY_CHANNEL);
    for (const channel of spec.notify.channels) {
      if (channel.type === 'pairing') {
        if (!routes.some((p) => p.id === channel.pairingId)) errors.push(`Notification pairing "${channel.pairingId}" does not exist.`);
      } else if (channel.type !== 'me' && !ctx.principal.permissions.has(NOTIFICATIONS_FEATURE)) {
        errors.push(`A ${channel.type} channel needs the Settings: Notifications permission. Use { type: 'me' } or a pairing instead.`);
      }
    }
    const reading = describeJudge(spec);
    const channels = resolveChannels({ spec }, mine, routes).map((c) => c.label);
    return errors.length ? { ok: false, errors, spec, reading, channels } : { ok: true, spec, reading, channels };
  }

  async function checkOrThrow(rawSpec: unknown): Promise<WatchSpec> {
    const checked = await check(rawSpec);
    if (!checked.ok) throw new ToolAccessError(`The watch is not valid: ${checked.errors.join(' ')}`);
    return checked.spec;
  }

  const latestAuditSeq = ctx.latestAuditSeq ?? (() => makeAuditEventSource().latestSeq(getCurrentTenantId()));

  const firstRun = (spec: WatchSpec, now: Date): Date => {
    if (!spec.schedule) return now;
    const next = nextRun(spec.schedule.cron, spec.schedule.timezone, now);
    if (!next) throw new ToolAccessError('The schedule has no next run.');
    return next;
  };

  const goals = () => {
    if (!ctx.goals) throw new ToolAccessError('Goals are not available here.');
    return ctx.goals();
  };
  const NOT_YOUR_GOAL = 'That goal is not one of your goals.';
  const GOAL_PAUSED = 'That goal is paused, so no watch can be added to it.';
  const ownGoal = async (id: string): Promise<GoalView | null> => {
    const goal = await goals().get(id);
    return goal && goal.ownerId === ctx.principal.userId ? goal : null;
  };
  // Why a watch cannot join this goal, or null when it can.
  const goalRefusal = (goal: GoalView | null) => (!goal ? NOT_YOUR_GOAL : goal.status !== 'active' ? GOAL_PAUSED : null);

  // Policy C: the assistant changes a watch it manages for the caller's active goal without a card.
  const managedGoal = async (watch: WatchView): Promise<GoalView | null> => {
    if (watch.managedBy !== 'agent' || !watch.goalId || watch.ownerId !== ctx.principal.userId || !ctx.goals) return null;
    const goal = await ctx.goals().get(watch.goalId);
    return goal && goal.ownerId === ctx.principal.userId && goal.status === 'active' ? goal : null;
  };
  const channelKeys = (spec: WatchSpec) => new Set(spec.notify.channels.map(channelKey));
  const sameKeys = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((k) => b.has(k));
  const newSpec = (input: { spec?: unknown }, watch: WatchView) =>
    input.spec === undefined ? watch.spec : restoreRedactedChannels(input.spec, watch.spec);
  // A goal watch keeps its goal only while it belongs to the goal owner.
  const keepsGoal = async (watch: WatchView): Promise<{ keeps: boolean; goal: GoalView | null }> => {
    if (!watch.goalId) return { keeps: true, goal: null };
    const goal = ctx.goals ? await ctx.goals().get(watch.goalId) : null;
    return { keeps: goal?.ownerId === ctx.principal.userId, goal };
  };

  const getWatch = async (id: string): Promise<WatchView> => {
    const watch = await ctx.repository().get(id);
    if (!watch) throw new ToolAccessError('Watch not found.');
    return watch;
  };

  const history: EventHistory = ctx.auditHistory ?? ((q) => makeAuditRepository().recentEvents(q, { visible: ctx.visible }));
  const cacheScope = `${ctx.principal.tenantId}:${ctx.principal.userId}`;
  const runBacktest = (spec: WatchSpec, budgetMs?: number) =>
    cachedBacktest(cacheScope, spec, [...readByName.values()], ctx.now(), { history, ...(budgetMs ? { budgetMs } : {}) });
  const backtestText = async (spec: WatchSpec, budgetMs: number) =>
    spec.forEach ? NO_FOREACH_BACKTEST_NOTE : spec.judge.tier === 'A' ? backtestSummary(await runBacktest(spec, budgetMs), spec) : NO_AI_BACKTEST_NOTE;

  const dryCall: Call = (tool, toolArgs) => withTimeout(tool.run(toolArgs), DRY_RUN_STEP_MS, tool.name);

  // An event watch is tried on the newest matching change, as of the time it happened.
  async function eventDryRun(spec: EventWatchSpec, now: Date): Promise<DryRun> {
    const [entry] = await history(historyQuery(spec, now, 1));
    if (!entry) return { result: null, outcome: 'not-run', values: {}, note: NO_RECENT_CHANGE };
    return { ...(await dryRun(spec, new Date(entry.occurredAt), entry)), change: testedChange(entry) };
  }

  // A collection watch reads its list now and tries the first items.
  async function collectionDryRun(spec: WatchSpec, now: Date): Promise<DryRun> {
    const forEach = spec.forEach!;
    let result: unknown;
    try {
      result = await dryCall(readByName.get(forEach.tool)!, resolveWatchArgs(forEach.args, now, watchTimezone(spec)));
    } catch (err) {
      return { result: null, outcome: 'error', values: {}, error: `forEach (${forEach.tool}): ${err instanceof Error ? err.message : String(err)}` };
    }
    const list = collectionList(result);
    if (!list) return { result: null, outcome: 'error', values: {}, error: notAList(forEach.tool) };
    const items = collectionItems(list, forEach.key);
    const perRun = forEachLimit(spec);
    const runs = Math.ceil(items.length / perRun);
    const note = `The list has ${items.length} item${items.length === 1 ? '' : 's'} now; each run checks up to ${perRun}${runs > 1 ? `, so a full pass takes ${runs} runs` : ''}.`;
    if (items.length === 0) return { result: null, outcome: 'skipped', values: {}, note };
    if (spec.judge.tier === 'C') return { result: null, outcome: 'not-run', values: {}, note: `${C_DRAFT_NOTE} ${note}` };
    const tried: Array<{ key: string } & DryRun> = [];
    for (const { key, item } of items.slice(0, spec.judge.tier === 'A' ? DRY_RUN_ITEMS : 1)) tried.push({ key, ...(await dryRun(spec, now, undefined, item)) });
    const alert = tried.some((t) => t.result === true);
    const allOk = tried.every((t) => t.result === false);
    return {
      result: alert ? true : allOk ? false : null,
      outcome: alert ? 'alert' : allOk ? 'ok' : tried.some((t) => t.outcome === 'error') ? 'error' : 'skipped',
      values: {},
      note: `${note} Tried the first ${tried.length}.`,
      items: tried,
    };
  }

  async function dryRun(spec: WatchSpec, now: Date, entry?: AuditEntryView, item?: Record<string, unknown>): Promise<DryRun> {
    const judge = spec.judge;
    if (judge.tier === 'A') {
      const judged = await judgeAt(spec, readByName, now, dryCall, entry, item);
      return {
        result: judged.outcome === 'alert' ? true : judged.outcome === 'ok' ? false : null,
        outcome: judged.outcome,
        values: judged.values,
        ...(judged.error ? { error: judged.error } : {}),
      };
    }
    const observed = await observeAt(spec, readByName, now, dryCall, entry, item);
    if (!observed.ok) return { result: null, outcome: 'error', values: {}, error: observed.error };
    const small = sampleTooSmall(spec, observed.data);
    if (small) return { result: null, outcome: 'skipped', values: small };
    if (judge.tier === 'C') return { result: null, outcome: 'not-run', values: {}, note: C_DRAFT_NOTE };
    if (!ctx.llm) return { result: null, outcome: 'error', values: {}, error: NO_MODEL_ERROR };
    const data = Object.fromEntries(
      [...(entry ? [EVENT_ROOT] : []), ...(item ? [ITEM_ROOT] : []), ...judge.observeIds].map((id) => [id, observed.data[id]]),
    );
    const judged = await ctx.llm.judge({ tier: 'B', question: judge.question, data }).catch(() => ({ kind: 'failed' as const, error: JUDGE_FAILED }));
    if (judged.kind === 'over-budget') return { result: null, outcome: 'skipped', values: {}, error: BUDGET_EXHAUSTED_RUN };
    if (judged.kind === 'no-model') return { result: null, outcome: 'error', values: {}, error: NO_MODEL_ERROR };
    if (judged.kind === 'failed') return { result: null, outcome: 'error', values: {}, error: judged.error };
    const values = { verdict: judged.alert, reason: judged.reason === null ? null : redactAiText(judged.reason) };
    return { result: judged.alert, outcome: judged.alert === null ? 'skipped' : judged.alert ? 'alert' : 'ok', values };
  }

  const ownerLabels = async (ids: string[]): Promise<Map<string, string>> => {
    const unique = [...new Set([...ids, ctx.principal.userId])];
    const users = await (ctx.users ?? findUsers)(unique);
    const labels = new Map(users.map((u) => [u.id, u.name?.trim() || u.email]));
    return new Map(unique.map((id) => {
      const label = labels.get(id) ?? 'a removed user';
      return [id, id === ctx.principal.userId ? `${label} (you)` : label];
    }));
  };
  const ownerOf = async (w: WatchView) => (await ownerLabels([w.ownerId])).get(w.ownerId)!;

  const summarize = (w: WatchView, owner: string) => ({
    id: w.id,
    name: w.name,
    sentence: w.sentence,
    owner,
    state: w.state,
    pausedReason: w.pausedReason,
    consecutiveErrors: w.consecutiveErrors,
    reading: describeJudge(w.spec),
    schedule: w.spec.schedule,
    trigger: describeTrigger(w.spec) || null,
    forEach: describeForEach(w.spec) || null,
    items: w.foreachState?.total ?? null,
    observe: w.spec.observe.map((s) => s.tool),
    nextRunAt: w.nextRunAt,
    lastRunAt: w.lastRunAt,
    lastAlertAt: w.lastAlertAt,
    goalId: w.goalId,
    managedBy: w.managedBy,
  });

  const draft: AgentTool = {
    name: 'draft_watch',
    kind: 'read',
    title: 'Draft watch',
    description: `Check a watch before saving it: validates the spec, explains the rule, lists the next 3 runs (or the trigger of an event watch) and the channels, runs the observe steps once now (an event watch on its newest matching change, a collection watch on its first items), then evaluates a tier A rule (and backtests it on the last 30 days when possible) or asks a tier B question once; a tier C investigation is not run. Always call this before save_watch and fix every error it returns. name is a short title, sentence is the user's request in one sentence. ${specGuide()}`,
    inputSchema: draftSchema,
    async run(args) {
      const input = parseArgs(draftSchema, args) as z.infer<typeof draftSchema>;
      const checked = await check(input.spec, { draft: true });
      const now = ctx.now();
      if (!checked.spec) return { valid: false, errors: checked.ok ? [] : checked.errors };
      const spec = checked.spec;
      const base = {
        reading: checked.reading,
        schedule: spec.schedule ? { cron: spec.schedule.cron, timezone: spec.schedule.timezone, nextRuns: nextRuns(spec, now) } : null,
        ...(isEventWatch(spec) ? { trigger: describeTrigger(spec) } : {}),
        ...(spec.forEach ? { forEach: describeForEach(spec) } : {}),
        channels: checked.channels,
      };
      if (!checked.ok) return { valid: false, errors: checked.errors, ...base };
      const current = isEventWatch(spec) ? await eventDryRun(spec, now) : spec.forEach ? await collectionDryRun(spec, now) : await dryRun(spec, now);
      if (spec.forEach) return { valid: true, tier: spec.judge.tier, ...base, current, backtest: null, backtestNote: NO_FOREACH_BACKTEST_NOTE };
      if (spec.judge.tier !== 'A') return { valid: true, tier: spec.judge.tier, ...base, current, backtest: null, backtestNote: NO_AI_BACKTEST_NOTE };
      const backtest = await runBacktest(spec);
      return { valid: true, tier: 'A', ...base, current, backtest: { ...backtest, summary: backtestSummary(backtest, spec) } };
    },
  };

  const save: AgentTool = {
    name: 'save_watch',
    kind: 'write',
    title: 'Save watch',
    description: 'Save a watch that draft_watch reported valid. Same input as draft_watch, plus goalId (one of your goals, see list_goals) to add the watch to that goal, managed by you. The watch then runs on its schedule (or on each matching change) without the assistant and notifies its channels when the rule becomes true.',
    inputSchema: saveSchema,
    async preview(args) {
      const input = args as z.infer<typeof saveSchema>;
      const checked = await check(input.spec);
      const changes: ActionPreview['changes'] = [
        { field: 'Name', before: null, after: input.name },
        { field: 'Sentence', before: null, after: input.sentence },
      ];
      const goal = input.goalId ? await ownGoal(input.goalId) : null;
      if (goal) changes.push({ field: 'Goal', before: null, after: goal.text });
      const refusal = input.goalId ? goalRefusal(goal) : null;
      if (refusal) return { changes, note: `This watch cannot be saved: ${refusal}` };
      if (checked.spec) {
        changes.push(
          { field: 'Schedule', before: null, after: scheduleText(checked.spec, ctx.now()) },
          { field: 'Rule', before: null, after: checked.reading ?? null },
          { field: 'Channels', before: null, after: (checked.channels ?? []).join(', ') },
        );
      }
      if (checked.ok) changes.push({ field: 'Backtest', before: null, after: await backtestText(checked.spec, PREVIEW_BACKTEST_MS) });
      return checked.ok ? { changes } : { changes, note: `This watch cannot be saved: ${checked.errors.join(' ')}` };
    },
    async run(args) {
      const input = parseArgs(saveSchema, args) as z.infer<typeof saveSchema>;
      const spec = await checkOrThrow(input.spec);
      const refusal = input.goalId ? goalRefusal(await ownGoal(input.goalId)) : null;
      if (refusal) throw new ToolAccessError(refusal);
      const repository = ctx.repository();
      const { watchLimit } = await budget();
      if ((await repository.count()) >= watchLimit) {
        throw new ToolAccessError(`This store already has ${watchLimit} watches. Delete one first.`);
      }
      const now = ctx.now();
      const watch = await repository.create({
        ownerId: ctx.principal.userId,
        name: input.name,
        sentence: input.sentence,
        spec,
        nextRunAt: firstRun(spec, now),
        linkOrigin: ctx.linkOrigin,
        ...(isEventWatch(spec) ? { eventCursor: await latestAuditSeq() } : {}),
        ...(input.goalId ? { goalId: input.goalId, managedBy: 'agent' as const } : {}),
      });
      return { id: watch.id, name: watch.name, nextRunAt: watch.nextRunAt, ...(watch.goalId ? { goalId: watch.goalId } : {}) };
    },
  };

  const label = (i: number, w: { name: string }) => `Watch ${i + 1} (${w.name})`;

  const createGoal: AgentTool = {
    name: 'create_goal',
    kind: 'write',
    title: 'Start goal',
    description: `Start a goal: an ongoing responsibility the user handed to you (for example "look after my live pages"), with the 1 to ${GOAL_WATCHES_MAX} watches that carry it out, proposed together on one card. text is the goal in the user's words; each watch has the same name, sentence and spec as save_watch, and every spec must pass draft_watch first. Running it saves the goal and its watches, owned by you and managed by you; this conversation becomes the goal's conversation. A store has at most ${GOAL_LIMIT} active goals, and goal watches count toward the watch limit.`,
    inputSchema: goalSchema,
    async preview(args) {
      const input = args as z.infer<typeof goalSchema>;
      const checks = await Promise.all(input.watches.map((w) => check(w.spec)));
      const backtestBudget = Math.floor(PREVIEW_BACKTEST_MS / Math.max(1, checks.filter((c) => c.ok).length));
      const changes: ActionPreview['changes'] = [{ field: 'Goal', before: null, after: input.text }];
      const errors: string[] = [];
      for (const [i, w] of input.watches.entries()) {
        const checked = checks[i]!;
        const head = `Watch ${i + 1}`;
        changes.push({ field: head, before: null, after: w.name });
        if (checked.spec) {
          changes.push(
            { field: `${head} schedule`, before: null, after: scheduleText(checked.spec, ctx.now()) },
            { field: `${head} rule`, before: null, after: checked.reading ?? null },
            { field: `${head} channels`, before: null, after: (checked.channels ?? []).join(', ') },
          );
        }
        if (checked.ok) changes.push({ field: `${head} backtest`, before: null, after: await backtestText(checked.spec, backtestBudget) });
        else errors.push(`${label(i, w)}: ${checked.errors.join(' ')}`);
      }
      return errors.length ? { changes, note: `This goal cannot be started: ${errors.join(' ')}` } : { changes };
    },
    async run(args) {
      const input = parseArgs(goalSchema, args) as z.infer<typeof goalSchema>;
      const specs: WatchSpec[] = [];
      for (const [i, w] of input.watches.entries()) {
        const checked = await check(w.spec);
        if (!checked.ok) throw new ToolAccessError(`${label(i, w)} is not valid: ${checked.errors.join(' ')}`);
        specs.push(checked.spec);
      }
      const now = ctx.now();
      const cursor = specs.some(isEventWatch) ? await latestAuditSeq() : null;
      const watches = input.watches.map((w, i) => ({
        name: w.name,
        sentence: w.sentence,
        spec: specs[i]!,
        nextRunAt: firstRun(specs[i]!, now),
        linkOrigin: ctx.linkOrigin,
        ...(isEventWatch(specs[i]!) ? { eventCursor: cursor } : {}),
      }));
      const { watchLimit } = await budget();
      try {
        const created = await goals().create(
          { ownerId: ctx.principal.userId, conversationId: ctx.conversationId?.() ?? null, text: input.text, now, watchLimit },
          watches,
        );
        return {
          goal: { id: created.goal.id, text: created.goal.text },
          watches: created.watches.map((w) => ({ id: w.id, name: w.name, nextRunAt: w.nextRunAt })),
        };
      } catch (err) {
        if (err instanceof GoalLimitError) throw new ToolAccessError(err.message);
        throw err;
      }
    },
  };

  const listGoals: AgentTool = {
    name: 'list_goals',
    kind: 'read',
    title: 'List goals',
    description: 'List the goals you look after (every user\'s goals with the Settings: Agent permission): the goal text, owner, status, review state and last review note, and its watches (id, name, state, managedBy).',
    inputSchema: z.object({}),
    async run() {
      const all = ctx.principal.permissions.has(SETTINGS_AGENT_FEATURE);
      const [rows, watches] = await Promise.all([goals().list(all ? {} : { ownerId: ctx.principal.userId }), ctx.repository().list()]);
      const labels = await ownerLabels(rows.map((g) => g.ownerId));
      return {
        goals: rows.map((g) => ({
          id: g.id,
          text: g.text,
          owner: labels.get(g.ownerId)!,
          status: g.status,
          reviewState: g.reviewState,
          lastReviewAt: g.lastReviewAt,
          lastReviewNote: mayReadGoalNote(g, watches, ctx.principal, ctx.visible) ? g.lastReviewNote : null,
          nextReviewAt: g.reviewDueAt,
          watches: watches
            .filter((w) => w.goalId === g.id)
            .map((w) => ({ id: w.id, name: w.name, state: w.state, managedBy: w.managedBy })),
        })),
        max: GOAL_LIMIT,
      };
    },
  };

  const update: AgentTool = {
    name: 'update_watch',
    kind: 'write',
    title: 'Update watch',
    description: `Change a watch's name, sentence or spec. The spec is replaced whole: first read the current spec with get_watch, change only what you mean to change and keep the rest (channels, observe args, forEach args, cooldownMinutes) as get_watch returned it; channels shown with ${REDACTED_VALUE} keep their stored values when copied unchanged. Run draft_watch on the new spec first. You become the watch's owner, so it must only observe tools you can use. A watch you manage for one of your active goals is changed at once, without a card, when the new spec keeps exactly the same channels; adding or removing a destination is proposed as a card, like any other change. Changing another user's goal watch takes it out of that goal.`,
    inputSchema: updateSchema,
    async autoApply(args) {
      const parsed = updateSchema.safeParse(args);
      if (!parsed.success) return false;
      const watch = await ctx.repository().get(parsed.data.id);
      const goal = watch ? await managedGoal(watch) : null;
      if (!watch || !goal) return false;
      if (parsed.data.spec === undefined) return true;
      const checked = await check(restoreRedactedChannels(parsed.data.spec, watch.spec));
      if (!checked.ok) return false;
      return sameKeys(channelKeys(checked.spec), channelKeys(watch.spec));
    },
    async preview(args) {
      const input = args as z.infer<typeof updateSchema>;
      const watch = await getWatch(input.id);
      const checked = await check(newSpec(input, watch));
      const now = ctx.now();
      const routes = await pairings();
      const row = (field: string, before: string, after: string | undefined) => ({ field, before, after: after ?? before });
      const changes: ActionPreview['changes'] = [
        row('Name', watch.name, input.name),
        row('Sentence', watch.sentence, input.sentence),
        row('Schedule', scheduleText(watch.spec, now), checked.spec && scheduleText(checked.spec, now)),
        row('Rule', describeJudge(watch.spec), checked.reading),
        row('Channels', resolveChannels(watch, null, routes).map((c) => c.label).join(', '), checked.channels?.join(', ')),
      ];
      const labels = await ownerLabels([watch.ownerId]);
      changes.push(row('Owner', labels.get(watch.ownerId)!, labels.get(ctx.principal.userId)!));
      const membership = await keepsGoal(watch);
      if (!membership.keeps) changes.push({ field: 'Goal', before: membership.goal?.text ?? null, after: '(none)' });
      if (checked.ok && input.spec !== undefined) {
        changes.push({ field: 'Backtest', before: null, after: await backtestText(checked.spec, PREVIEW_BACKTEST_MS) });
      }
      return checked.ok ? { changes } : { changes, note: `This change cannot be saved: ${checked.errors.join(' ')}` };
    },
    async run(args) {
      const input = parseArgs(updateSchema, args) as z.infer<typeof updateSchema>;
      const watch = await getWatch(input.id);
      const spec = await checkOrThrow(newSpec(input, watch));
      const active = watch.state !== 'paused';
      const { keeps } = await keepsGoal(watch);
      const updated = await ctx.repository().update(watch.id, {
        ownerId: ctx.principal.userId,
        ...(keeps ? {} : { goalId: null, managedBy: null }),
        name: input.name ?? watch.name,
        sentence: input.sentence ?? watch.sentence,
        spec,
        ...(active ? { nextRunAt: firstRun(spec, ctx.now()) } : {}),
        ...(input.spec !== undefined ? { consecutiveErrors: 0, foreachState: null, ...(active ? { state: 'ok' as const } : {}) } : {}),
        ...(isEventWatch(spec) && watch.eventCursor === null ? { eventCursor: await latestAuditSeq() } : {}),
        linkOrigin: ctx.linkOrigin ?? watch.linkOrigin,
      });
      if (!updated) throw new ToolAccessError('Watch not found.');
      return summarize(updated, await ownerOf(updated));
    },
  };

  const pause: AgentTool = {
    name: 'pause_watch',
    kind: 'write',
    title: 'Pause watch',
    description: 'Pause a watch (paused: true) or resume it (paused: false). Resuming clears its error count and schedules the next run from now; an event watch resumes from now, so changes made while it was paused do not alert. A watch you manage for one of your active goals is paused or resumed at once, without a card.',
    inputSchema: pauseSchema,
    async autoApply(args) {
      const parsed = pauseSchema.safeParse(args);
      if (!parsed.success) return false;
      const watch = await ctx.repository().get(parsed.data.id);
      return Boolean(watch && (await managedGoal(watch)));
    },
    async preview(args) {
      const input = args as z.infer<typeof pauseSchema>;
      const watch = await getWatch(input.id);
      return {
        changes: [
          { field: 'Watch', before: null, after: watch.name },
          { field: 'Owner', before: null, after: await ownerOf(watch) },
          { field: 'State', before: watch.state, after: input.paused ? 'paused' : 'ok' },
        ],
      };
    },
    async run(args) {
      const input = parseArgs(pauseSchema, args) as z.infer<typeof pauseSchema>;
      const watch = await getWatch(input.id);
      const patch = input.paused
        ? { state: 'paused' as const, pausedReason: USER_PAUSED }
        : {
            state: 'ok' as const,
            consecutiveErrors: 0,
            pausedReason: null,
            nextRunAt: firstRun(watch.spec, ctx.now()),
            ...(isEventWatch(watch.spec) ? { eventCursor: await latestAuditSeq() } : {}),
          };
      const updated = await ctx.repository().update(watch.id, patch);
      if (!updated) throw new ToolAccessError('Watch not found.');
      return summarize(updated, await ownerOf(updated));
    },
  };

  const remove: AgentTool = {
    name: 'delete_watch',
    kind: 'write',
    title: 'Delete watch',
    destructive: true,
    description: 'Delete a watch and its run history.',
    inputSchema: idSchema,
    async preview(args) {
      const watch = await getWatch((args as z.infer<typeof idSchema>).id);
      return {
        changes: [
          { field: 'Watch', before: watch.name, after: null },
          { field: 'Owner', before: await ownerOf(watch), after: null },
          { field: 'Rule', before: describeJudge(watch.spec), after: null },
        ],
      };
    },
    async run(args) {
      const input = parseArgs(idSchema, args) as z.infer<typeof idSchema>;
      if (!(await ctx.repository().remove(input.id))) throw new ToolAccessError('Watch not found.');
      return { deleted: input.id };
    },
  };

  const list: AgentTool = {
    name: 'list_watches',
    kind: 'read',
    title: 'List watches',
    description: 'List this store\'s watches (from every user) with their state, rule, schedule and last runs.',
    inputSchema: z.object({}),
    async run() {
      const [watches, { watchLimit }] = await Promise.all([ctx.repository().list(), budget()]);
      const labels = await ownerLabels(watches.map((w) => w.ownerId));
      return { watches: watches.map((w) => summarize(w, labels.get(w.ownerId)!)), max: watchLimit };
    },
  };

  const read: AgentTool = {
    name: 'get_watch',
    kind: 'read',
    title: 'Get watch',
    description: `One watch with its full spec (schedule or trigger, forEach, observe with args, judge, notify channels, cooldownMinutes), owner, state and goal. Hook URLs and webhook secrets show as ${REDACTED_VALUE}. Read it before update_watch, which replaces the spec whole.`,
    inputSchema: idSchema,
    async run(args) {
      const input = parseArgs(idSchema, args) as z.infer<typeof idSchema>;
      const watch = await getWatch(input.id);
      return {
        id: watch.id,
        name: watch.name,
        sentence: watch.sentence,
        owner: await ownerOf(watch),
        state: watch.state,
        pausedReason: watch.pausedReason,
        goalId: watch.goalId,
        managedBy: watch.managedBy,
        spec: redactWatchSpec(watch.spec),
      };
    },
  };

  const runs: AgentTool = {
    name: 'list_watch_runs',
    kind: 'read',
    title: 'List watch runs',
    description: `Recent runs of one watch, newest first: outcome (ok, alert, recovered, error, skipped, paused), the values the rule read, errors and notification results. limit defaults to 10, at most ${RUNS_LIMIT_MAX}.`,
    inputSchema: runsSchema,
    async run(args) {
      const input = parseArgs(runsSchema, args) as z.infer<typeof runsSchema>;
      const watch = await getWatch(input.id);
      const rows = await ctx.repository().listRuns(watch.id, input.limit ?? 10);
      const mayRead = canReadWatchData(watch.spec, ctx.principal, ctx.visible);
      return { watch: { id: watch.id, name: watch.name }, runs: rows.map(({ observation: _observation, ...r }) => presentRun(r, mayRead)) };
    },
  };

  return [draft, save, update, pause, remove, list, read, runs, createGoal, listGoals];
}

export function watchAgentToolInfo() {
  const unavailable = () => {
    throw new Error('Tool info only');
  };
  const tools = watchAgentTools({
    principal: { kind: 'user', userId: '', tenantId: '', permissions: { has: () => false } } as unknown as Principal,
    visible: { all: false, funnelIds: [] },
    readTools: [],
    repository: unavailable,
    linkOrigin: null,
    now: () => new Date(),
    pairings: async () => [],
  });
  return tools.map((t) => ({ group: 'Watches', name: t.name, title: t.title ?? t.name, description: t.description }));
}
