import { z } from 'zod';
import { actionGroupHints, actionLabel, featureForAction, isCoalescingAction, triggerActionsForPattern } from '@/lib/audit/actions';
import { isFeishuWebhookUrl, type DeliveryChannel } from '@/lib/services/notification-routing-types';
import type { FeatureKey } from '@/modules/shared-kernel/feature-key';
import { eventMacroErrors, itemMacroErrors, usesEventMacro, usesItemMacro } from './macros';
import { describe as describeRule, type Cond, type Expr } from './rule';
import { checkSchedule, isValidTimezone, MIN_INTERVAL_MS } from './schedule';

export const MAX_OBSERVE = 5;
export const MAX_CHANNELS = 5;
export const MAX_MESSAGE = 500;
export const MAX_SPEC_BYTES = 32 * 1024;
export const DEFAULT_COOLDOWN_MINUTES = 60;

export const MAX_QUESTION = 500;
export const MAX_TASK = 1000;
export const MAX_TRIGGER_ACTIONS = 20;
export const MAX_TRIGGER_ENTITY_IDS = 50;
// The root a tier A rule reads the matched audit entry from in an event watch.
export const EVENT_ROOT = 'event';
// The root a judge reads the current item from in a collection (forEach) watch.
export const ITEM_ROOT = 'item';
export const FOREACH_LIMIT_MAX = 50;
export const FOREACH_AI_LIMIT_MAX = 20;
export const FOREACH_LIST_FIELDS = ['items', 'rows', 'pages', 'entries', 'links'] as const;
export const TIER_MIN_INTERVAL_MINUTES = { A: 5, B: 60, C: 360 } as const;
export const MIN_SAMPLE_REQUIRED =
  "Metric watches need judge.minSample, for example { path: 'm.total.lp1', min: 100 }.";

const METRIC_TOOL = 'query_metric';
const PATH = /^[^.\s]+(\.[^.\s]+)*$/;

const pathSchema = z.string().regex(PATH, 'Paths are dot-separated, for example m.total.paid.');

const exprSchema: z.ZodType<Expr> = z.lazy(() =>
  z.union([
    z.strictObject({ num: z.number().finite() }),
    z.strictObject({ path: pathSchema }),
    z.strictObject({ count: pathSchema }),
    z.strictObject({ op: z.enum(['+', '-', '*', '/']), args: z.tuple([exprSchema, exprSchema]) }),
    z.strictObject({ pct_change: z.tuple([exprSchema, exprSchema]) }),
  ]),
);

export const condSchema: z.ZodType<Cond> = z.lazy(() =>
  z.union([
    z.strictObject({ cmp: z.enum(['>', '>=', '<', '<=', '==', '!=']), left: exprSchema, right: exprSchema }),
    z.strictObject({ and: z.array(condSchema).min(1) }),
    z.strictObject({ or: z.array(condSchema).min(1) }),
    z.strictObject({ not: condSchema }),
    z.strictObject({ contains: z.strictObject({ path: pathSchema, text: z.string().min(1).max(200) }) }),
    z.strictObject({ any: z.strictObject({ path: pathSchema, where: condSchema }) }),
    z.strictObject({ all: z.strictObject({ path: pathSchema, where: condSchema }) }),
  ]),
);

const isHttpUrl = (v: string, protocols: string[]) => {
  try {
    return protocols.includes(new URL(v).protocol);
  } catch {
    return false;
  }
};

const literalChannelSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('email'), recipients: z.array(z.email()).min(1).max(20) }),
  z.object({
    type: z.literal('slack'),
    webhookUrl: z.string().refine((v) => isHttpUrl(v, ['https:']), 'Slack webhookUrl must be https.'),
  }),
  z.object({
    type: z.literal('webhook'),
    url: z.string().refine((v) => isHttpUrl(v, ['http:', 'https:']), 'Webhook url must be http(s).'),
    secret: z.string().optional(),
  }),
  z.object({
    type: z.literal('feishu'),
    webhookUrl: z.string().refine(isFeishuWebhookUrl, 'Feishu webhookUrl must be a Feishu or Lark custom bot address (https://open.feishu.cn/open-apis/bot/v2/hook/...).'),
    secret: z.string().optional(),
  }),
]) satisfies z.ZodType<DeliveryChannel>;

export type WatchChannel = { type: 'me' } | { type: 'pairing'; pairingId: string } | DeliveryChannel;

const channelSchema: z.ZodType<WatchChannel> = z.union([
  z.object({ type: z.literal('me') }),
  z.object({ type: z.literal('pairing'), pairingId: z.string().min(1) }),
  literalChannelSchema,
]);

// Identifies a destination: two channels with the same key notify the same place.
export function channelKey(channel: WatchChannel): string {
  switch (channel.type) {
    case 'me':
      return 'me';
    case 'pairing':
      return `pairing:${channel.pairingId}`;
    case 'email':
      return `email:${[...new Set(channel.recipients.map((r) => r.trim().toLowerCase()))].sort().join(',')}`;
    case 'slack':
      return `slack:${channel.webhookUrl}`;
    case 'webhook':
      return `webhook:${channel.url}${channel.secret === undefined ? '' : `#${fingerprint(channel.secret)}`}`;
    case 'feishu':
      return `feishu:${channel.webhookUrl}${channel.secret === undefined ? '' : `#${fingerprint(channel.secret)}`}`;
  }
}

// FNV-1a: tells secrets apart without putting them in the key.
function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(16);
}

const minSampleSchema = z.object({ path: pathSchema, min: z.number().finite().min(1) });

export const eventTriggerSchema = z.object({
  events: z.object({
    actions: z.array(z.string().trim().min(1).max(160)).min(1).max(MAX_TRIGGER_ACTIONS),
    entityType: z.string().trim().min(1).max(64).optional(),
    entityIds: z.array(z.string().min(1).max(200)).min(1).max(MAX_TRIGGER_ENTITY_IDS).optional(),
    // Date macros resolve in it; the watch tools fill the site timezone when it is missing.
    timezone: z.string().min(1).max(64).optional(),
  }),
});

export type EventTrigger = z.output<typeof eventTriggerSchema>;

export const forEachSchema = z.object({
  tool: z.string().min(1).max(64),
  args: z.record(z.string(), z.unknown()).default({}),
  key: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, 'forEach.key is the name of an item field, for example pageId.'),
  limit: z.number().int().min(1).max(FOREACH_LIMIT_MAX).optional(),
});

export type ForEach = z.output<typeof forEachSchema>;

// Exactly one of schedule and trigger is set; validateWatchSpec enforces it.
export const watchSpecSchema = z.object({
  schedule: z.object({ cron: z.string().min(1).max(100), timezone: z.string().min(1).max(64) }).optional(),
  trigger: eventTriggerSchema.optional(),
  forEach: forEachSchema.optional(),
  observe: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/, 'Observe ids are lowercase letters, digits and _, starting with a letter.'),
        tool: z.string().min(1).max(64),
        args: z.record(z.string(), z.unknown()),
      }),
    )
    .max(MAX_OBSERVE),
  judge: z.discriminatedUnion('tier', [
    z.object({ tier: z.literal('A'), rule: condSchema, minSample: minSampleSchema.optional() }),
    z.object({
      tier: z.literal('B'),
      question: z.string().trim().min(1).max(MAX_QUESTION),
      observeIds: z.array(z.string()).max(MAX_OBSERVE),
      minSample: minSampleSchema.optional(),
    }),
    z.object({ tier: z.literal('C'), task: z.string().trim().min(1).max(MAX_TASK) }),
  ]),
  notify: z.object({
    channels: z.array(channelSchema).min(1).max(MAX_CHANNELS),
    message: z.string().max(MAX_MESSAGE).optional(),
    explain: z.boolean().default(false),
  }),
  cooldownMinutes: z.number().int().min(5).max(10080).default(DEFAULT_COOLDOWN_MINUTES),
});

type ParsedSpec = z.output<typeof watchSpecSchema>;
// Rows saved before explain existed are read back without it.
export type WatchSpec = Omit<ParsedSpec, 'notify'> & { notify: Omit<ParsedSpec['notify'], 'explain'> & { explain?: boolean } };

export type EventWatchSpec = WatchSpec & { trigger: EventTrigger; schedule?: undefined };

// Fallback only for event specs stored without a timezone; the watch tools always fill one.
export const EVENT_TIMEZONE = 'UTC';
export const watchTimezone = (spec: Pick<WatchSpec, 'schedule' | 'trigger'>): string =>
  spec.schedule?.timezone ?? spec.trigger?.events.timezone ?? EVENT_TIMEZONE;

export function withEventTimezone(spec: WatchSpec, siteTimezone: string): WatchSpec {
  if (!spec.trigger || spec.trigger.events.timezone) return spec;
  return { ...spec, trigger: { events: { ...spec.trigger.events, timezone: siteTimezone } } };
}

export const isEventWatch = (spec: Pick<WatchSpec, 'trigger'>): spec is EventWatchSpec => !!spec.trigger;

export function describeTrigger(spec: Pick<WatchSpec, 'trigger'>): string {
  const events = spec.trigger?.events;
  if (!events) return '';
  const when = `When: ${events.actions.map(actionLabel).join(', ')}`;
  if (!events.entityIds?.length) return events.entityType ? `${when}, on ${events.entityType}` : when;
  return `${when}, for ${events.entityType ? `${events.entityType} ` : ''}${events.entityIds.join(', ')}`;
}

// Items checked per run: forEach.limit, at most 20 when an AI judges each item.
export function forEachLimit(spec: Pick<WatchSpec, 'forEach' | 'judge'>): number {
  const cap = spec.judge.tier === 'A' ? FOREACH_LIMIT_MAX : FOREACH_AI_LIMIT_MAX;
  return Math.min(spec.forEach?.limit ?? cap, cap);
}

export function describeForEach(spec: Pick<WatchSpec, 'forEach' | 'judge'>): string {
  if (!spec.forEach) return '';
  return `For each item of ${spec.forEach.tool} (by ${spec.forEach.key}, up to ${forEachLimit(spec)} per run)`;
}

export function describeJudge(spec: Pick<WatchSpec, 'judge'>): string {
  const judge = spec.judge;
  if (judge.tier === 'B') return `Asks: ${judge.question}`;
  if (judge.tier === 'C') return `Investigates: ${judge.task}`;
  return describeRule(judge.rule);
}

export type WatchSpecValidation = { ok: true; spec: WatchSpec } | { ok: false; errors: string[] };

function rulePaths(cond: Cond, inItem: boolean, out: Array<{ path: string; inItem: boolean }>) {
  const expr = (e: Expr) => {
    if ('path' in e) out.push({ path: e.path, inItem });
    else if ('count' in e) out.push({ path: e.count, inItem });
    else if ('op' in e) e.args.forEach(expr);
    else if ('pct_change' in e) e.pct_change.forEach(expr);
  };
  if ('cmp' in cond) {
    expr(cond.left);
    expr(cond.right);
  } else if ('and' in cond) cond.and.forEach((c) => rulePaths(c, inItem, out));
  else if ('or' in cond) cond.or.forEach((c) => rulePaths(c, inItem, out));
  else if ('not' in cond) rulePaths(cond.not, inItem, out);
  else if ('contains' in cond) out.push({ path: cond.contains.path, inItem });
  else {
    const q = 'any' in cond ? cond.any : cond.all;
    out.push({ path: q.path, inItem });
    rulePaths(q.where, true, out);
  }
  return out;
}

export const MAX_DEPTH = 32;
export const TOO_DEEP = 'Rule is nested too deeply (max 32 levels).';

function exceedsDepth(value: unknown, depth: number): boolean {
  if (value === null || typeof value !== 'object') return false;
  if (depth > MAX_DEPTH) return true;
  const children = Array.isArray(value) ? value : Object.values(value);
  return children.some((child) => exceedsDepth(child, depth + 1));
}

const issuePath = (path: PropertyKey[]) => path.map(String).join('.');

export interface SpecPermissions {
  has(feature: FeatureKey): boolean;
}

// permissions are the owner's: an event trigger is valid only for actions whose feature the owner holds.
export function validateWatchSpec(
  input: unknown,
  opts: { minIntervalMinutes?: number; permissions?: SpecPermissions } = {},
): WatchSpecValidation {
  try {
    return validate(input, opts.minIntervalMinutes === undefined ? MIN_INTERVAL_MS : opts.minIntervalMinutes * 60 * 1000, opts.permissions);
  } catch (err) {
    return { ok: false, errors: [`Invalid spec: ${err instanceof Error ? err.message : String(err)}`] };
  }
}

function triggerErrors(trigger: EventTrigger, permissions: SpecPermissions | undefined): string[] {
  const errors: string[] = [];
  const timezone = trigger.events.timezone;
  if (timezone !== undefined && !isValidTimezone(timezone)) errors.push(`trigger.events.timezone: unknown timezone "${timezone}".`);
  for (const pattern of trigger.events.actions) {
    if (isCoalescingAction(pattern)) {
      errors.push(
        `trigger.events.actions: "${pattern}" cannot trigger a watch. Draft saves do not change what visitors see; use page.published to react to changes that go live.`,
      );
      continue;
    }
    const actions = triggerActionsForPattern(pattern);
    if (actions.length === 0) {
      errors.push(`trigger.events.actions: Unknown action "${pattern}". Use an exact action or one of ${actionGroupHints().join(', ')}.`);
      continue;
    }
    const missing = [...new Set(actions.map(featureForAction))].filter((f) => !f || !permissions?.has(f));
    if (missing.length) errors.push(`trigger.events.actions: "${pattern}" needs the ${missing.join(', ')} permission.`);
  }
  return errors;
}

function validate(input: unknown, minIntervalMs: number, permissions: SpecPermissions | undefined): WatchSpecValidation {
  if (exceedsDepth(input, 1)) return { ok: false, errors: [TOO_DEEP] };
  let json: string | undefined;
  try {
    json = JSON.stringify(input);
  } catch {
    return { ok: false, errors: ['The spec must be plain JSON.'] };
  }
  if (json !== undefined && new TextEncoder().encode(json).length > MAX_SPEC_BYTES) {
    return { ok: false, errors: ['The spec is larger than 32 KB.'] };
  }

  const parsed = watchSpecSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => (i.path.length ? `${issuePath(i.path)}: ${i.message}` : i.message)),
    };
  }
  const spec = parsed.data;
  const errors: string[] = [];
  const onEvents = !!spec.trigger;
  if (spec.schedule && spec.trigger) errors.push('A watch has either a schedule or trigger.events, not both.');
  if (!spec.schedule && !spec.trigger) errors.push('A watch needs a schedule or trigger.events.');
  if (spec.trigger) errors.push(...triggerErrors(spec.trigger, permissions));
  const forEach = spec.forEach;
  if (forEach && spec.trigger) errors.push('forEach works only on scheduled watches: an event watch already checks each matching change.');
  if (forEach && spec.judge.tier !== 'A' && (forEach.limit ?? 0) > FOREACH_AI_LIMIT_MAX) {
    errors.push(`forEach.limit: tier ${spec.judge.tier} watches check at most ${FOREACH_AI_LIMIT_MAX} items per run.`);
  }
  if (forEach && (usesEventMacro(forEach.args) || usesItemMacro(forEach.args))) errors.push('forEach.args: only date macros work here.');

  const ids = new Set<string>();
  for (const step of spec.observe) {
    if (ids.has(step.id)) errors.push(`Duplicate observe id "${step.id}".`);
    if (onEvents && step.id === EVENT_ROOT) errors.push(`Observe id "${EVENT_ROOT}" is reserved for the matched entry.`);
    if (forEach && step.id === ITEM_ROOT) errors.push(`Observe id "${ITEM_ROOT}" is reserved for the current item.`);
    ids.add(step.id);
    if (!onEvents && usesEventMacro(step.args)) errors.push(`observe ${step.id}: $event macros work only in event watches.`);
    for (const bad of eventMacroErrors(step.args)) errors.push(`observe ${step.id}: ${bad} is not an $event field.`);
    if (!forEach && usesItemMacro(step.args)) errors.push(`observe ${step.id}: $item macros work only in forEach watches.`);
    for (const bad of itemMacroErrors(step.args)) errors.push(`observe ${step.id}: ${bad} is not an $item field; use "$item.<field>".`);
  }
  const roots = new Set([...ids, ...(onEvents ? [EVENT_ROOT] : []), ...(forEach ? [ITEM_ROOT] : [])]);
  const perEntry = onEvents || !!forEach;

  const judge = spec.judge;
  if (!perEntry && judge.tier !== 'C' && spec.observe.length === 0) errors.push(`Tier ${judge.tier} watches need at least one observe step.`);
  if (!perEntry && judge.tier === 'B' && judge.observeIds.length === 0) errors.push('judge.observeIds: name at least one observe id.');
  if (judge.tier !== 'C' && spec.observe.some((s) => s.tool === METRIC_TOOL) && !judge.minSample) {
    errors.push(MIN_SAMPLE_REQUIRED);
  }
  if (judge.tier === 'B') {
    for (const id of judge.observeIds) {
      if (!ids.has(id)) errors.push(`judge.observeIds: "${id}" is not a declared observe id (${[...ids].join(', ')}).`);
    }
  }

  const paths = judge.tier === 'A' ? rulePaths(judge.rule, false, []) : [];
  if (judge.tier !== 'C' && judge.minSample) paths.push({ path: judge.minSample.path, inItem: false });
  for (const { path, inItem } of paths) {
    const head = path.split('.')[0];
    if (inItem) {
      if (path !== '$' && !path.startsWith('$.')) errors.push(`Path "${path}" inside any/all must start with "$.".`);
    } else if (path === '$' || !roots.has(head)) {
      errors.push(`Path "${path}" must start with a declared observe id (${[...roots].join(', ')}).`);
    }
  }

  if (spec.schedule) {
    const effectiveMinMs = Math.max(minIntervalMs, TIER_MIN_INTERVAL_MINUTES[judge.tier] * 60 * 1000);
    const scheduleError = checkSchedule(spec.schedule.cron, spec.schedule.timezone, new Date(), effectiveMinMs);
    if (scheduleError) errors.push(`schedule: ${scheduleError}`);
  }

  return errors.length ? { ok: false, errors } : { ok: true, spec };
}
