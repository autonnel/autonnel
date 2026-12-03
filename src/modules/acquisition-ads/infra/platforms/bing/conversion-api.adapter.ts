import type { PlatformConversionApiPort } from '../../../application/ports/outbound';

type FetchLike = typeof fetch;
const CAPI_BASE = 'https://capi.uet.microsoft.com/v1';

// Microsoft wants msclkid as a 32-char hex UUID without hyphens.
function normalizeMsclkid(raw: string): string {
  return raw.replace(/-/g, '').toLowerCase();
}

// Microsoft Advertising UET Conversions API. The destination externalId is the UET tag id and the
// access token is that tag's CAPI token.
export class BingConversionApiAdapter implements PlatformConversionApiPort {
  readonly platform = 'BING' as const;
  constructor(private readonly fetchImpl: FetchLike = (input, init) => fetch(input, init)) {}

  async sendConversion(
    input: Parameters<PlatformConversionApiPort['sendConversion']>[0],
  ): ReturnType<PlatformConversionApiPort['sendConversion']> {
    const userData: Record<string, string> = {};
    const msclkid = input.payload.clickIds.find((c) => c.field === 'msclkid');
    if (msclkid) userData.msclkid = normalizeMsclkid(msclkid.value);
    if (input.payload.hashedEmail) userData.em = input.payload.hashedEmail;
    if (input.payload.hashedPhone) userData.ph = input.payload.hashedPhone;
    // Microsoft rejects an event with no identifier at all; the event id is the stable fallback.
    if (Object.keys(userData).length === 0) userData.anonymousId = input.event.eventId;

    const event: Record<string, unknown> = {
      eventType: 'custom',
      eventId: input.event.eventId,
      eventName: input.event.eventName,
      eventTime: Math.floor(input.event.eventTimeMs / 1000),
      userData,
    };
    if (input.event.sourceUrl) event.eventSourceUrl = input.event.sourceUrl;
    if (input.event.value) {
      event.customData = {
        value: input.event.value.amountMinor / 100,
        currency: input.event.value.currencyCode,
      };
    }

    const res = await this.fetchImpl(`${CAPI_BASE}/${encodeURIComponent(input.destination.externalId)}/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${input.accessToken}` },
      body: JSON.stringify({ data: [event] }),
    });

    if (res.ok) {
      const ref = res.headers.get('x-request-id') ?? res.headers.get('request-id') ?? undefined;
      return { acknowledged: true, providerRef: ref };
    }
    let detail = '';
    try {
      const json = (await res.json()) as { error?: { code?: string; message?: string } };
      if (json.error) detail = `: ${json.error.code ?? ''} ${json.error.message ?? ''}`.trimEnd();
    } catch {
      // Non-JSON error body; the status code alone is reported.
    }
    const retryable = res.status >= 500 || res.status === 429;
    return { acknowledged: false, error: `BING CAPI ${res.status}${detail}`, retryable };
  }
}
