import type { PlatformConversionApiPort } from '../../../application/ports/outbound';
import { decryptCredentials } from '@/lib/services/credentials-crypto';
import { metaCapability } from './capability';

type FetchLike = typeof fetch;

export class MetaConversionApiAdapter implements PlatformConversionApiPort {
  readonly platform = 'META' as const;
  // Arrow, not bare `fetch`: called as `this.fetchImpl(...)` a bare reference rebinds `this` and
  // Workers throws "Illegal invocation". The arrow always calls global fetch unbound.
  constructor(private readonly fetchImpl: FetchLike = (input, init) => fetch(input, init)) {}

  async sendConversion(
    input: Parameters<PlatformConversionApiPort['sendConversion']>[0],
  ): ReturnType<PlatformConversionApiPort['sendConversion']> {
    const userData: Record<string, unknown> = {};
    if (input.payload.hashedEmail) userData.em = [input.payload.hashedEmail];
    if (input.payload.hashedPhone) userData.ph = [input.payload.hashedPhone];
    const fbc = input.payload.clickIds.find((c) => c.field === 'fbc');
    if (fbc) userData.fbc = fbc.value;

    const { match, items, orderId } = input.payload.meta ?? {};
    if (match?.fbp && /^fb\.\d+\.\d{13}\.\d{1,25}$/.test(match.fbp)) userData.fbp = match.fbp;
    for (const [key, value] of Object.entries(match?.hashes ?? {})) {
      if (value && /^[a-f0-9]{64}$/.test(value)) userData[key] = [value];
    }
    if (match?.encryptedBrowser?.startsWith('enc:v1:')) {
      const browser = decryptCredentials<{ ip?: string; userAgent?: string }>(match.encryptedBrowser);
      if (browser.ip) userData.client_ip_address = browser.ip;
      if (browser.userAgent) userData.client_user_agent = browser.userAgent;
    }
    const data = [{
      event_name: input.event.eventName,
      event_time: Math.floor(input.event.eventTimeMs / 1000),
      event_id: input.event.eventId,
      action_source: 'website',
      ...(input.event.sourceUrl ? { event_source_url: input.event.sourceUrl } : {}),
      user_data: userData,
      custom_data: input.event.value
        ? {
            value: input.event.value.amountMinor / 100,
            currency: input.event.value.currencyCode,
            order_id: orderId,
            ...(items?.length && {
              content_type: 'product',
              contents: items.map(i => ({ id: i.id, quantity: i.quantity, item_price: i.itemPriceMinor / 100 })),
              num_items: items.reduce((sum, i) => sum + i.quantity, 0),
            }),
          }
        : undefined,
    }];

    const url = `https://graph.facebook.com/${metaCapability.apiVersion}/${input.destination.externalId}/events?access_token=${encodeURIComponent(input.accessToken)}`;
    const body: Record<string, unknown> = { data };
    if (input.testEventCode) body.test_event_code = input.testEventCode;

    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (res.ok) {
      const json = (await res.json().catch(() => null)) as { events_received?: number; fbtrace_id?: string } | null;
      if (json?.events_received !== data.length) {
        const count = Number.isSafeInteger(json?.events_received) ? json?.events_received : 'missing or invalid';
        const trace = json?.fbtrace_id ? ` [fbtrace ${json.fbtrace_id}]` : '';
        return { acknowledged: false, error: `META CAPI ${res.status}: events_received=${count}${trace}`, retryable: true };
      }
      return { acknowledged: true, providerRef: json.fbtrace_id, eventsReceived: json.events_received };
    }
    const retryable = res.status >= 500 || res.status === 429;
    return { acknowledged: false, error: `META CAPI ${res.status}${await metaErrorDetail(res)}`, retryable };
  }
}

interface MetaErrorBody {
  error?: {
    message?: string;
    code?: number;
    error_subcode?: number;
    error_user_msg?: string;
    fbtrace_id?: string;
  };
}

const MAX_DETAIL_LENGTH = 400;

async function metaErrorDetail(res: Response): Promise<string> {
  let body: MetaErrorBody;
  try {
    body = (await res.json()) as MetaErrorBody;
  } catch {
    return '';
  }
  const e = body.error;
  if (!e) return '';
  const code = [e.code, e.error_subcode].filter((v) => v !== undefined).join('/');
  const parts = [
    code ? `code ${code}` : '',
    e.message ?? '',
    e.error_user_msg && e.error_user_msg !== e.message ? `(${e.error_user_msg})` : '',
    e.fbtrace_id ? `[fbtrace ${e.fbtrace_id}]` : '',
  ].filter(Boolean);
  if (!parts.length) return '';
  const detail = `: ${parts.join(' ')}`;
  return detail.length > MAX_DETAIL_LENGTH ? `${detail.slice(0, MAX_DETAIL_LENGTH - 3)}...` : detail;
}
