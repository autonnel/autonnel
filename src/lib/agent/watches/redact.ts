import type { WatchChannel, WatchSpec } from './spec';
import type { NotifyResult } from './types';

const URL_RE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)]+/gi;

export function stripUrls(text: string): string {
  return text.replace(URL_RE, (u) => {
    try {
      return new URL(u).host || 'url';
    } catch {
      return 'url';
    }
  });
}

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,24}/gi;
const LINK_RE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)]+|\b(?:[a-z0-9-]+\.)+[a-z]{2,24}\b(?:\/[^\s"'<>)]*)?/gi;
const TRAILING = /[.,;:!?]+$/;

// Model-written text can repeat customer data or injected links; channels get neither.
export function redactAiText(text: string): string {
  return text.replace(EMAIL_RE, '[email]').replace(LINK_RE, (match) => `[link]${match.match(TRAILING)?.[0] ?? ''}`);
}

export function stripNotified(notified: NotifyResult[]): NotifyResult[] {
  return notified.map((n) => (n.error ? { ...n, error: stripUrls(n.error) } : n));
}

export const REDACTED_VALUE = '[redacted]';

// Hook credentials can sit in the path, so only the origin is kept; the marker names the stored channel.
const marker = (index: number) => `[redacted:${index}]`;

function originOf(text: string): string {
  try {
    return new URL(text).origin;
  } catch {
    return '';
  }
}

function redactChannel(channel: WatchChannel, index: number): WatchChannel {
  const hidden = (url: string) => (originOf(url) ? `${originOf(url)}/${marker(index)}` : marker(index));
  switch (channel.type) {
    case 'slack':
      return { ...channel, webhookUrl: hidden(channel.webhookUrl) };
    case 'webhook':
      return { ...channel, url: hidden(channel.url), ...(channel.secret !== undefined ? { secret: marker(index) } : {}) };
    case 'feishu':
      return { ...channel, webhookUrl: hidden(channel.webhookUrl), ...(channel.secret !== undefined ? { secret: marker(index) } : {}) };
    default:
      return channel;
  }
}

// What the model may read of a watch: hook credentials and webhook secrets are replaced by REDACTED_VALUE.
export function redactWatchSpec(spec: WatchSpec): WatchSpec {
  return { ...spec, notify: { ...spec.notify, channels: spec.notify.channels.map((c, i) => redactChannel(c, i)) } };
}

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_k, v) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v,
  );

export const hasRedactedValue = (value: unknown): boolean => /\[redacted[:\]]/.test(JSON.stringify(value ?? null));

// A channel copied unchanged from redactWatchSpec gets its own stored values back; anything else is left as given.
export function restoreRedactedChannels(raw: unknown, current: WatchSpec): unknown {
  const notify = (raw as { notify?: { channels?: unknown } } | null)?.notify;
  if (!notify || !Array.isArray(notify.channels)) return raw;
  const channels = notify.channels.map((c: unknown) => {
    const indexes = new Set([...JSON.stringify(c ?? null).matchAll(/\[redacted:(\d+)\]/g)].map((m) => Number(m[1])));
    if (indexes.size !== 1) return c;
    const index = [...indexes][0]!;
    const stored = current.notify.channels[index];
    return stored && canonical(redactChannel(stored, index)) === canonical(c) ? stored : c;
  });
  return { ...(raw as object), notify: { ...notify, channels } };
}
