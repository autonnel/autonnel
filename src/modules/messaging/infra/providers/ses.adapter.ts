import { signAwsV4 } from './sigv4';
import { httpError } from './types';
import type { MessageDeliveryProviderPort, SendEmailInput, SendEmailResult, DeliveryReceiptEvent } from '../../application/ports/outbound';

export interface SesConfig {
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

// The region becomes part of the request host, so only real AWS region names are accepted.
const REGION_RE = /^[a-z]{2}(-[a-z]+)+-\d$/;

export function isSesRegion(region: string): boolean {
  return REGION_RE.test(region);
}

// SES rejects raw non-ASCII in the From display name: it must be an RFC 2047 encoded word.
function formatFrom(address: string, name?: string): string {
  if (!name) return address;
  if (/[^\x20-\x7e]/.test(name)) {
    const bytes = new TextEncoder().encode(name);
    return `=?UTF-8?B?${btoa(String.fromCharCode(...bytes))}?= <${address}>`;
  }
  return /[",:;<>@()[\]\\]/.test(name) ? `"${name.replace(/["\\]/g, '\\$&')}" <${address}>` : `${name} <${address}>`;
}

export class SesHttpEmailAdapter implements MessageDeliveryProviderPort {
  readonly slug = 'ses';
  constructor(private readonly config: SesConfig) {}

  async send(input: SendEmailInput): Promise<SendEmailResult> {
    if (!isSesRegion(this.config.region)) throw httpError(`ses send failed: invalid region ${this.config.region}`, 400);
    const host = `email.${this.config.region}.amazonaws.com`;
    const path = '/v2/email/outbound-emails';
    const headers = Object.entries(input.headers ?? {}).map(([Name, Value]) => ({ Name, Value }));
    const body = JSON.stringify({
      FromEmailAddress: formatFrom(input.from, input.fromName),
      Destination: { ToAddresses: [input.to] },
      ReplyToAddresses: input.replyTo ? [input.replyTo] : undefined,
      Content: {
        Simple: {
          Subject: { Data: input.subject, Charset: 'UTF-8' },
          Body: { Html: { Data: input.html, Charset: 'UTF-8' }, Text: { Data: input.text, Charset: 'UTF-8' } },
          Headers: headers.length ? headers : undefined,
        },
      },
    });
    const signed = await signAwsV4({
      method: 'POST', host, region: this.config.region, service: 'ses', path, body,
      accessKeyId: this.config.accessKeyId, secretAccessKey: this.config.secretAccessKey, now: new Date(),
    });
    const res = await fetch(`https://${host}${path}`, { method: 'POST', headers: { ...signed, 'Content-Type': 'application/json' }, body });
    if (!res.ok) {
      const detail = ((await res.json().catch(() => null)) as { message?: string; Message?: string } | null);
      throw httpError(`ses send failed: ${res.status} ${detail?.message ?? detail?.Message ?? ''}`.trim(), res.status);
    }
    const json = (await res.json()) as { MessageId: string };
    return { providerMessageId: json.MessageId };
  }

  // SES delivery notifications arrive via SNS (configured out-of-band); the SNS payload body is the event.
  async parseWebhook(payload: unknown): Promise<DeliveryReceiptEvent[]> {
    const p = payload as { eventType?: string; mail?: { messageId: string }; bounce?: { bounceType: string }; delivery?: unknown; complaint?: unknown };
    const messageId = p.mail?.messageId ?? '';
    if (!messageId) return [];
    const occurredAt = new Date();
    if (p.eventType === 'Delivery' || p.delivery) return [{ providerMessageId: messageId, kind: 'DELIVERED', recipient: '', occurredAt }];
    if (p.eventType === 'Bounce' || p.bounce) return [{ providerMessageId: messageId, kind: p.bounce?.bounceType === 'Permanent' ? 'HARD_BOUNCE' : 'SOFT_BOUNCE', recipient: '', occurredAt }];
    if (p.eventType === 'Complaint' || p.complaint) return [{ providerMessageId: messageId, kind: 'COMPLAINT', recipient: '', occurredAt }];
    return [];
  }
}
