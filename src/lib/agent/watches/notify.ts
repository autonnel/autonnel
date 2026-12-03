import { dispatchToChannel, type EmailSender } from '@/lib/services/notification-dispatcher';
import type { DeliveryChannel, NotificationPairing } from '@/lib/services/notification-routing-types';
import { PERSONAL_CHANNEL_LABEL, PERSONAL_CHANNEL_PAGE, toDeliveryChannel, type PersonalChannel } from '@/lib/notifications/personal-channel';
import { redactAiText } from './redact';
import type { RuleValue } from './rule';
import type { NotifyResult, WatchView } from './types';

export type WatchNotifyKind = 'alert' | 'reminder' | 'recovered' | 'error' | 'paused';

export interface WatchEventLine {
  action: string;
  label: string;
  url: string | null;
  actor: string;
  at: string;
  reason?: string | null;
}

export interface WatchItemLine {
  label: string;
  url: string | null;
  reason?: string | null;
}

export interface WatchItemGroup {
  count: number;
  lines: WatchItemLine[];
}

export interface WatchNotifyDetail {
  reading: string;
  // Collection watches: the items of this run that started failing, still fail (reminder due) or recovered.
  items?: { total: number; failing: WatchItemGroup; still: WatchItemGroup; recovered: WatchItemGroup };
  // Event watches: the entries of this run that alerted.
  events?: { total: number; lines: WatchEventLine[]; timezone: string };
  values: Record<string, RuleValue | boolean> | null;
  link: string | null;
  window?: string | null;
  reason?: string | null;
  explanation?: string | null;
}

export type ResolvedChannel = { label: string; channel: DeliveryChannel } | { label: string; error: string };

export const NO_PERSONAL_CHANNEL = `The owner has not set a notification method (${PERSONAL_CHANNEL_PAGE}).`;

export const WATCH_NOTIFY_PURPOSE = 'agent.watch';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function resolveChannels(
  watch: Pick<WatchView, 'spec'>,
  owner: PersonalChannel | null,
  routes: NotificationPairing[],
): ResolvedChannel[] {
  return watch.spec.notify.channels.map((c): ResolvedChannel => {
    if (c.type === 'me') {
      return owner ? { label: `Me (${PERSONAL_CHANNEL_LABEL[owner.type]})`, channel: toDeliveryChannel(owner) } : { label: 'Me', error: NO_PERSONAL_CHANNEL };
    }
    if (c.type === 'pairing') {
      const pairing = routes.find((p) => p.id === c.pairingId);
      if (!pairing) return { label: `Pairing ${c.pairingId}`, error: 'Pairing not found' };
      const label = `Pairing: ${pairing.name}`;
      return pairing.enabled ? { label, channel: pairing.channel } : { label, error: 'Pairing is disabled' };
    }
    if (c.type === 'email') return { label: `Email (${plural(c.recipients.length, 'recipient')})`, channel: c };
    if (c.type === 'slack') return { label: 'Slack', channel: c };
    if (c.type === 'feishu') return { label: 'Feishu bot', channel: c };
    return { label: 'Webhook', channel: c };
  });
}

const SUBJECT: Record<WatchNotifyKind, string> = {
  alert: 'Watch alert',
  reminder: 'Watch reminder',
  recovered: 'Watch recovered',
  error: 'Watch failing',
  paused: 'Watch paused',
};

const HEADLINE: Record<WatchNotifyKind, string> = {
  alert: 'The rule is true.',
  reminder: 'The rule is still true.',
  recovered: 'The rule is no longer true.',
  error: 'The watch failed 3 times in a row and will keep retrying. Its run history has the errors.',
  paused: 'The watch was paused and will not run until it is resumed.',
};

const AI_HEADLINE: Partial<Record<WatchNotifyKind, string>> = {
  alert: 'The AI check says to alert.',
  reminder: 'The AI check still says to alert.',
  recovered: 'The AI check no longer says to alert.',
};

export const EVENT_LINES_MAX = 20;

function formatAt(at: string, timezone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(at))
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} ${timezone}`;
}

function renderEventMessage(
  watch: Pick<WatchView, 'name' | 'spec'>,
  detail: WatchNotifyDetail & { events: NonNullable<WatchNotifyDetail['events']> },
): { subject: string; body: string } {
  const { total, lines, timezone } = detail.events;
  const aiJudged = (watch.spec?.judge?.tier ?? 'A') !== 'A';
  const out = [`${plural(total, 'change')} matched ${watch.name}`];
  for (const l of lines.slice(0, EVENT_LINES_MAX)) {
    const target = l.url ? `${l.label} (${l.url})` : l.label;
    const why = l.reason ? ` - ${redactAiText(l.reason)}` : '';
    out.push(`  ${l.action} ${target} by ${l.actor} at ${formatAt(l.at, timezone)}${why}`);
  }
  const shown = Math.min(lines.length, EVENT_LINES_MAX);
  if (total > shown) out.push(`  and ${total - shown} more`);
  out.push(`${aiJudged ? 'Check' : 'Rule'}: ${detail.reading}`);
  if (detail.explanation) out.push(`Explanation: ${redactAiText(detail.explanation)}`);
  const message = watch.spec?.notify?.message;
  if (message) out.push(`Message: ${message}`);
  if (detail.link) out.push(`Open: ${detail.link}`);
  return { subject: `[Autonnel] ${SUBJECT.alert}: ${watch.name}`, body: out.join('\n') };
}

const ITEM_HEADINGS = [
  ['failing', 'Newly failing'],
  ['still', 'Still failing'],
  ['recovered', 'Recovered'],
] as const;

function renderItemsMessage(
  watch: Pick<WatchView, 'name' | 'spec'>,
  kind: WatchNotifyKind,
  detail: WatchNotifyDetail & { items: NonNullable<WatchNotifyDetail['items']> },
): { subject: string; body: string } {
  const aiJudged = (watch.spec?.judge?.tier ?? 'A') !== 'A';
  const out = [`Watch: ${watch.name}`, `Checks ${plural(detail.items.total, 'item')}.`];
  for (const [field, heading] of ITEM_HEADINGS) {
    const group = detail.items[field];
    if (group.count === 0) continue;
    out.push(`${heading} (${group.count}):`);
    for (const l of group.lines.slice(0, EVENT_LINES_MAX)) {
      const target = l.url && l.url !== l.label ? `${l.label} (${l.url})` : l.label;
      out.push(`  ${target}${l.reason ? ` - ${redactAiText(l.reason)}` : ''}`);
    }
    const shown = Math.min(group.lines.length, EVENT_LINES_MAX);
    if (group.count > shown) out.push(`  and ${group.count - shown} more`);
  }
  out.push(`${aiJudged ? 'Check' : 'Rule'}: ${detail.reading}`);
  if (detail.explanation) out.push(`Explanation: ${redactAiText(detail.explanation)}`);
  const message = watch.spec?.notify?.message;
  if (message) out.push(`Message: ${message}`);
  if (detail.link) out.push(`Open: ${detail.link}`);
  return { subject: `[Autonnel] ${SUBJECT[kind]}: ${watch.name}`, body: out.join('\n') };
}

// Only numbers reach a notification: string values come straight from observations.
const formatValue = (v: RuleValue | boolean) => (typeof v === 'number' ? String(Number(v.toFixed(4))) : v === null ? 'n/a' : null);

export function renderWatchMessage(
  watch: Pick<WatchView, 'name' | 'spec'>,
  kind: WatchNotifyKind,
  detail: WatchNotifyDetail,
): { subject: string; body: string } {
  if (kind === 'alert' && detail.events) return renderEventMessage(watch, { ...detail, events: detail.events });
  if (detail.items && (kind === 'alert' || kind === 'reminder' || kind === 'recovered')) {
    return renderItemsMessage(watch, kind, { ...detail, items: detail.items });
  }
  const tier = watch.spec?.judge?.tier ?? 'A';
  const aiJudged = tier !== 'A';
  const lines = [`Watch: ${watch.name}`, (aiJudged && AI_HEADLINE[kind]) || HEADLINE[kind]];
  if (detail.reason) lines.push(`Reason: ${detail.reason}`);
  lines.push(`${aiJudged ? 'Check' : 'Rule'}: ${detail.reading}`);
  const why = aiJudged && AI_HEADLINE[kind] ? detail.values?.reason : null;
  if (typeof why === 'string' && why) lines.push(`Why: ${redactAiText(why)}`);
  const values = Object.entries(detail.values ?? {})
    .map(([k, v]) => [k, formatValue(v)] as const)
    .filter(([, v]) => v !== null);
  if (values.length > 0) lines.push('Values:', ...values.map(([k, v]) => `  ${k} = ${v}`));
  if (detail.explanation) lines.push(`Explanation: ${redactAiText(detail.explanation)}`);
  if (detail.window) lines.push(`Window: ${detail.window}`);
  const message = watch.spec?.notify?.message;
  if (message) lines.push(`Message: ${message}`);
  if (detail.link) lines.push(`Open: ${detail.link}`);
  return { subject: `[Autonnel] ${SUBJECT[kind]}: ${watch.name}`, body: lines.join('\n') };
}

export async function deliverWatchNotification(
  watch: WatchView,
  kind: WatchNotifyKind,
  detail: WatchNotifyDetail,
  ctx: { tenantId: string; ownerChannel: PersonalChannel | null; routes: NotificationPairing[]; send: EmailSender },
): Promise<NotifyResult[]> {
  const msg = { tenantId: ctx.tenantId, purpose: WATCH_NOTIFY_PURPOSE, ...renderWatchMessage(watch, kind, detail) };
  const results: NotifyResult[] = [];
  for (const target of resolveChannels(watch, ctx.ownerChannel, ctx.routes)) {
    if ('error' in target) {
      results.push({ channel: target.label, status: 'failed', error: target.error });
      continue;
    }
    try {
      const res = await dispatchToChannel(target.channel, msg, ctx.send);
      results.push(res.error ? { channel: target.label, status: res.status, error: res.error } : { channel: target.label, status: res.status });
    } catch (err) {
      results.push({ channel: target.label, status: 'failed', error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}
