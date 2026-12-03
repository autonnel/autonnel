import { createHmac } from 'node:crypto';
import { createLogger } from '@/lib/logger';
import type { DeliveryChannel, NotificationPairing } from '@/lib/services/notification-routing-types';
import { safeFetch } from '@/lib/utils/safe-url';

const logger = createLogger('NotificationDispatcher');

const HTTP_TIMEOUT_MS = 10_000;
const MAX_LOG_CONTENT_LENGTH = 8000;

export type NotificationChannel = 'email' | 'slack' | 'webhook' | 'feishu';

export interface DispatchResult {
  channel: NotificationChannel;
  status: 'sent' | 'failed';
  error?: string;
}

function truncate(s: string, max = MAX_LOG_CONTENT_LENGTH): string {
  if (!s) return '';
  return s.length > max ? s.slice(0, max) : s;
}

async function recordLog(args: {
  tenantId: string;
  channel: NotificationChannel;
  purpose: string;
  recipient: string;
  subject?: string;
  content: string;
  status: 'sent' | 'failed';
  error?: string;
}): Promise<void> {
  logger.info('notification dispatch', {
    tenantId: args.tenantId,
    channel: args.channel,
    purpose: args.purpose,
    recipient: args.recipient,
    subject: args.subject,
    status: args.status,
    error: args.error ? truncate(args.error, 2000) : undefined,
  });
}

// body is a string, not BodyInit: safeFetch pins the connection through a Node client that can
// only forward a string/bytes body. Both call sites already send a JSON string.
interface WebhookRequestInit {
  method?: string;
  headers?: HeadersInit;
  body?: string;
}

async function fetchWithTimeout(url: string, init: WebhookRequestInit): Promise<Response> {
  return safeFetch(url, {
    timeoutMs: HTTP_TIMEOUT_MS,
    maxBytes: MAX_LOG_CONTENT_LENGTH,
    method: init.method,
    headers: init.headers,
    body: init.body,
  });
}

function computeSignature(secret: string, body: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export type EmailSender = (input: { to: string; subject: string; html: string; text: string }) => Promise<void>;

export async function dispatchEmail(args: {
  tenantId: string;
  purpose: string;
  subject: string;
  body: string;
  htmlBody?: string;
  recipients: string[];
  send: EmailSender;
}): Promise<DispatchResult> {
  if (args.recipients.length === 0) {
    return { channel: 'email', status: 'failed', error: 'No recipients configured' };
  }

  let lastError: string | undefined;
  let queued = 0;
  for (const recipient of args.recipients) {
    try {
      const html =
        args.htmlBody ??
        `<pre style="font-family: ui-monospace, monospace; white-space: pre-wrap;">${escapeHtml(args.body)}</pre>`;
      await args.send({ to: recipient, subject: args.subject, html, text: args.body });

      await recordLog({
        tenantId: args.tenantId,
        channel: 'email',
        purpose: args.purpose,
        recipient,
        subject: args.subject,
        content: args.body,
        status: 'sent',
      });
      queued++;
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      await recordLog({
        tenantId: args.tenantId,
        channel: 'email',
        purpose: args.purpose,
        recipient,
        subject: args.subject,
        content: args.body,
        status: 'failed',
        error,
      });
      lastError = error;
    }
  }

  if (queued === 0) {
    return { channel: 'email', status: 'failed', error: lastError ?? 'All recipients failed' };
  }
  return { channel: 'email', status: 'sent' };
}

export async function dispatchSlack(args: {
  tenantId: string;
  purpose: string;
  subject: string;
  body: string;
  webhookUrl: string;
}): Promise<DispatchResult> {
  const text = `${args.subject}\n\n${args.body}`;
  try {
    const res = await fetchWithTimeout(args.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      const error = `HTTP ${res.status} ${res.statusText}${errBody ? ` — ${errBody.slice(0, 300)}` : ''}`;
      await recordLog({
        tenantId: args.tenantId,
        channel: 'slack',
        purpose: args.purpose,
        recipient: args.webhookUrl,
        subject: args.subject,
        content: text,
        status: 'failed',
        error,
      });
      return { channel: 'slack', status: 'failed', error };
    }
    await recordLog({
      tenantId: args.tenantId,
      channel: 'slack',
      purpose: args.purpose,
      recipient: args.webhookUrl,
      subject: args.subject,
      content: text,
      status: 'sent',
    });
    return { channel: 'slack', status: 'sent' };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await recordLog({
      tenantId: args.tenantId,
      channel: 'slack',
      purpose: args.purpose,
      recipient: args.webhookUrl,
      subject: args.subject,
      content: text,
      status: 'failed',
      error,
    });
    return { channel: 'slack', status: 'failed', error };
  }
}

export async function dispatchWebhook(args: {
  tenantId: string;
  purpose: string;
  subject: string;
  body: string;
  url: string;
  secret?: string;
}): Promise<DispatchResult> {
  const payload = {
    purpose: args.purpose,
    subject: args.subject,
    body: args.body,
    timestamp: new Date().toISOString(),
  };
  const bodyStr = JSON.stringify(payload);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (args.secret) {
    headers['X-Webhook-Signature'] = computeSignature(args.secret, bodyStr);
  }

  try {
    const res = await fetchWithTimeout(args.url, {
      method: 'POST',
      headers,
      body: bodyStr,
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      const error = `HTTP ${res.status} ${res.statusText}${errBody ? ` — ${errBody.slice(0, 300)}` : ''}`;
      await recordLog({
        tenantId: args.tenantId,
        channel: 'webhook',
        purpose: args.purpose,
        recipient: args.url,
        subject: args.subject,
        content: bodyStr,
        status: 'failed',
        error,
      });
      return { channel: 'webhook', status: 'failed', error };
    }
    await recordLog({
      tenantId: args.tenantId,
      channel: 'webhook',
      purpose: args.purpose,
      recipient: args.url,
      subject: args.subject,
      content: bodyStr,
      status: 'sent',
    });
    return { channel: 'webhook', status: 'sent' };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await recordLog({
      tenantId: args.tenantId,
      channel: 'webhook',
      purpose: args.purpose,
      recipient: args.url,
      subject: args.subject,
      content: bodyStr,
      status: 'failed',
      error,
    });
    return { channel: 'webhook', status: 'failed', error };
  }
}

const FEISHU_MAX_BODY = 4000;

function feishuSign(secret: string, timestampSec: string): string {
  return createHmac('sha256', `${timestampSec}\n${secret}`).update('').digest('base64');
}

// Feishu answers HTTP 200 for rejected messages too; only code 0 (StatusCode 0 on older bots) is success.
function feishuError(parsed: unknown): string | null {
  if (!parsed || typeof parsed !== 'object') return 'Feishu returned a non-JSON response';
  const r = parsed as { code?: unknown; msg?: unknown; StatusCode?: unknown; StatusMessage?: unknown };
  if (r.code === 0 || r.StatusCode === 0) return null;
  return `Feishu error ${String(r.code ?? r.StatusCode ?? 'unknown')}: ${String(r.msg ?? r.StatusMessage ?? '')}`;
}

const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return 'invalid url';
  }
};

export async function dispatchFeishu(args: {
  tenantId: string;
  purpose: string;
  subject: string;
  body: string;
  webhookUrl: string;
  secret?: string;
  now?: () => number;
}): Promise<DispatchResult> {
  const payload: Record<string, unknown> = {
    msg_type: 'interactive',
    card: {
      header: { title: { tag: 'plain_text', content: args.subject }, template: 'blue' },
      elements: [{ tag: 'div', text: { tag: 'plain_text', content: args.body.slice(0, FEISHU_MAX_BODY) } }],
    },
  };
  if (args.secret) {
    const timestamp = String(Math.floor((args.now ?? Date.now)() / 1000));
    payload.timestamp = timestamp;
    payload.sign = feishuSign(args.secret, timestamp);
  }
  // The hook path is the credential, so only its origin is logged.
  const log = (status: 'sent' | 'failed', error?: string) =>
    recordLog({ tenantId: args.tenantId, channel: 'feishu', purpose: args.purpose, recipient: originOf(args.webhookUrl), subject: args.subject, content: args.body, status, error });
  try {
    const res = await fetchWithTimeout(args.webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const text = await res.text().catch(() => '');
    let error: string | null;
    if (!res.ok) {
      error = `HTTP ${res.status} ${res.statusText}${text ? ` - ${text.slice(0, 300)}` : ''}`;
    } else {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
      error = feishuError(parsed);
    }
    await log(error ? 'failed' : 'sent', error ?? undefined);
    return error ? { channel: 'feishu', status: 'failed', error } : { channel: 'feishu', status: 'sent' };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await log('failed', error);
    return { channel: 'feishu', status: 'failed', error };
  }
}

export async function dispatchToChannel(
  channel: DeliveryChannel,
  msg: { tenantId: string; purpose: string; subject: string; body: string },
  send: EmailSender,
): Promise<DispatchResult> {
  switch (channel.type) {
    case 'email':
      return dispatchEmail({ ...msg, recipients: channel.recipients, send });
    case 'slack':
      if (!channel.webhookUrl) {
        return { channel: 'slack', status: 'failed', error: 'Missing slack webhook URL' };
      }
      return dispatchSlack({ ...msg, webhookUrl: channel.webhookUrl });
    case 'webhook':
      if (!channel.url) {
        return { channel: 'webhook', status: 'failed', error: 'Missing webhook URL' };
      }
      return dispatchWebhook({ ...msg, url: channel.url, secret: channel.secret });
    case 'feishu':
      if (!channel.webhookUrl) {
        return { channel: 'feishu', status: 'failed', error: 'Missing Feishu webhook URL' };
      }
      return dispatchFeishu({ ...msg, webhookUrl: channel.webhookUrl, secret: channel.secret });
  }
}

export async function sendTestNotification(args: {
  tenantId: string;
  pairing: NotificationPairing;
  send: EmailSender;
}): Promise<DispatchResult> {
  const subject = '[Autonnel] Test notification';
  const body = `This is a test notification from Autonnel. If you received this, your ${args.pairing.channel.type} integration is working.`;
  return dispatchToChannel(args.pairing.channel, { tenantId: args.tenantId, purpose: 'test', subject, body }, args.send);
}

export const _internal = {
  truncate,
  feishuSign,
  computeSignature,
  MAX_LOG_CONTENT_LENGTH,
};
