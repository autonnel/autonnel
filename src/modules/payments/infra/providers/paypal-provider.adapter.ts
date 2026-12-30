import type { PaymentProviderPort, ProviderCreateIntentInput, ProviderCreateIntentResult, ProviderCaptureResult, ProviderRefundResult, ParsedWebhook } from '../../application/ports/outbound';
import { CaptureDeclinedError, CapturePendingError } from '../../domain/errors';

type FetchFn = typeof fetch;

export interface PayPalTokenCache {
  get(key: string): Promise<string | null>;
  set(key: string, token: string, ttlSeconds: number): Promise<void>;
  delete(key: string): Promise<void>;
}

// PayPal tokens live ~9h; refresh well before expiry so a token never dies mid-request.
export const TOKEN_EXPIRY_MARGIN_SECONDS = 300;
const PAYPAL_TYPE_MAP: Record<string, string> = {
  'PAYMENT.CAPTURE.COMPLETED': 'PAYMENT_CAPTURED',
  'PAYMENT.CAPTURE.DENIED': 'PAYMENT_FAILED',
  'PAYMENT.CAPTURE.REFUNDED': 'REFUND_SUCCEEDED',
  'CUSTOMER.DISPUTE.CREATED': 'DISPUTE_CREATED',
};

function paymentSource(input: ProviderCreateIntentInput): Record<string, unknown> {
  const ctx = input.context;
  if (ctx?.instrument === 'card') {
    // Card Fields: 3DS runs in the SDK when the issuer or regulation requires it.
    return { card: { attributes: { verification: { method: 'SCA_WHEN_REQUIRED' } }, ...(ctx.returnUrl ? { experience_context: { return_url: ctx.returnUrl, cancel_url: ctx.returnUrl } } : {}) } };
  }
  // IMMEDIATE_PAYMENT_REQUIRED rejects eCheck and other delayed funding; default UNRESTRICTED would accept them.
  return { paypal: { experience_context: { payment_method_preference: 'IMMEDIATE_PAYMENT_REQUIRED', ...(ctx?.brandName ? { brand_name: ctx.brandName.slice(0, 127) } : {}) } } };
}

function capturedCard(order: any): { cardBrand?: string; last4?: string } {
  const card = order?.payment_source?.card;
  return { ...(card?.brand ? { cardBrand: card.brand } : {}), ...(card?.last_digits ? { last4: card.last_digits } : {}) };
}

type CaptureOutcome = 'CAPTURED' | 'PENDING' | 'FAILED';

// A declined capture still has an id and an amount, and its order can read COMPLETED: only the
// capture's own status says whether money moved. Unknown statuses count as pending, never as paid.
function captureOutcome(capture: any): CaptureOutcome {
  switch (capture?.status) {
    case 'COMPLETED':
    case 'PARTIALLY_REFUNDED':
      return 'CAPTURED';
    case 'DECLINED':
    case 'FAILED':
    case 'REFUNDED':
      return 'FAILED';
    default:
      return 'PENDING';
  }
}

// One order can hold several captures when an earlier attempt was declined.
function decisiveCapture(order: any): any {
  const captures: any[] = order?.purchase_units?.[0]?.payments?.captures ?? [];
  const byOutcome = (outcome: CaptureOutcome) => captures.find((c) => captureOutcome(c) === outcome);
  return byOutcome('CAPTURED') ?? byOutcome('PENDING') ?? captures.at(-1);
}

function describeCapture(capture: any): string {
  const code = capture.processor_response?.response_code;
  const reason = capture.status_details?.reason;
  return [capture.id, capture.status, reason, code && `processor ${code}`].filter(Boolean).join(' ');
}

export class PayPalProviderAdapter implements PaymentProviderPort {
  readonly slug = 'PAYPAL' as const;
  private readonly fetchFn: FetchFn;
  constructor(private readonly cfg: { clientId: string; clientSecret: string; baseUrl: string; webhookId: string; fetchFn?: FetchFn; tokenCache?: PayPalTokenCache }) {
    // Wrap, never bare `fetch`: stored on `this` and called as `this.fetchFn(...)`, a bare
    // reference rebinds `this` to the adapter and Workers throws "Illegal invocation". The
    // arrow always calls global fetch unbound.
    this.fetchFn = cfg.fetchFn ?? ((input, init) => fetch(input, init));
  }

  private tokenKey: Promise<string> | null = null;

  private cacheKey(): Promise<string> {
    this.tokenKey ??= (async () => {
      const raw = new TextEncoder().encode(`${this.cfg.baseUrl}|${this.cfg.clientId}|${this.cfg.clientSecret}`);
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', raw));
      return `paypal:token:${Array.from(digest.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('')}`;
    })();
    return this.tokenKey;
  }

  private async accessToken(): Promise<string> {
    const cache = this.cfg.tokenCache;
    if (cache) {
      const cached = await cache.get(await this.cacheKey());
      if (cached) return cached;
    }
    const basic = btoa(`${this.cfg.clientId}:${this.cfg.clientSecret}`);
    const res = await this.fetchFn(`${this.cfg.baseUrl}/v1/oauth2/token`, { method: 'POST', headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials' });
    const json: any = await res.json();
    if (!res.ok || !json.access_token) {
      throw new Error(`PayPal auth failed (${res.status}) at ${this.cfg.baseUrl}: ${json.error ?? ''} ${json.error_description ?? ''}`.trim());
    }
    const ttl = Number(json.expires_in) - TOKEN_EXPIRY_MARGIN_SECONDS;
    if (cache && ttl > 0) await cache.set(await this.cacheKey(), json.access_token, ttl);
    return json.access_token;
  }

  // For callers that call PayPal with this account themselves. Same cache as checkout, so the token
  // is valid for at least TOKEN_EXPIRY_MARGIN_SECONDS more; the client secret never leaves.
  issueAccessToken(): Promise<string> {
    return this.accessToken();
  }

  // A cached token can be revoked early (credential rotation); on 401 drop it and retry once.
  private async authed(path: string, init: RequestInit = {}): Promise<Response> {
    const send = async () => this.fetchFn(`${this.cfg.baseUrl}${path}`, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${await this.accessToken()}` } });
    const res = await send();
    if (res.status !== 401 || !this.cfg.tokenCache) return res;
    await this.cfg.tokenCache.delete(await this.cacheKey());
    return send();
  }

  async createIntent(input: ProviderCreateIntentInput): Promise<ProviderCreateIntentResult> {
    const res = await this.authed(`/v2/checkout/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'PayPal-Request-Id': input.idempotencyKey },
      body: JSON.stringify({ intent: 'CAPTURE', purchase_units: [{ custom_id: input.saleRef, amount: { currency_code: input.currencyCode, value: (input.amountMinor / 100).toFixed(2) } }], payment_source: paymentSource(input) }),
    });
    const json: any = await res.json();
    if (!res.ok || !json.id) {
      throw new Error(`PayPal create order failed (${res.status}): ${json.name ?? ''} ${json.message ?? JSON.stringify(json.details ?? json)}`.trim());
    }
    const approval = (json.links ?? []).find((l: any) => l.rel === 'approve')?.href ?? '';
    return { providerRef: { provider: 'PAYPAL', providerIntentId: json.id }, clientHandle: { provider: 'PAYPAL', kind: 'approval_url', value: approval } };
  }

  async authorize() { return { providerChargeId: '', status: 'AUTHORIZED' }; }

  // Raise the total of an approved-but-uncaptured order so an accepted upsell is captured in the
  // same payment. Items aren't set on our orders, so an amount-only PATCH stays consistent.
  async patchOrderAmount(orderId: string, currencyCode: string, totalMinor: number): Promise<void> {
    const getRes = await this.authed(`/v2/checkout/orders/${orderId}`);
    const order: any = await getRes.json();
    if (!getRes.ok) throw new Error(`PayPal get order failed (${getRes.status}): ${order?.message ?? ''}`.trim());
    const refId = order.purchase_units?.[0]?.reference_id || 'default';
    const res = await this.authed(`/v2/checkout/orders/${orderId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([
        { op: 'replace', path: `/purchase_units/@reference_id=='${refId}'/amount`, value: { currency_code: currencyCode, value: (totalMinor / 100).toFixed(2) } },
      ]),
    });
    if (!res.ok && res.status !== 204) {
      const json: any = await res.json().catch(() => ({}));
      throw new Error(`PayPal patch order failed (${res.status}): ${json?.message ?? JSON.stringify(json?.details ?? json)}`.trim());
    }
  }

  async getPayerEmail(orderId: string): Promise<string | null> {
    const res = await this.authed(`/v2/checkout/orders/${orderId}`);
    const order: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`PayPal get order failed (${res.status}): ${order?.message ?? ''}`.trim());
    const email = order?.payer?.email_address;
    return typeof email === 'string' && email ? email : null;
  }

  async capture(providerIntentId: string, idempotencyKey: string): Promise<ProviderCaptureResult> {
    const res = await this.authed(`/v2/checkout/orders/${providerIntentId}/capture`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'PayPal-Request-Id': idempotencyKey } });
    let json: any = await res.json().catch(() => ({}));
    if (!res.ok && json?.details?.some((d: any) => d.issue === 'ORDER_ALREADY_CAPTURED')) {
      const existing = await this.authed(`/v2/checkout/orders/${providerIntentId}`);
      if (existing.ok) json = await existing.json();
    }
    let cap = decisiveCapture(json);
    if (cap && captureOutcome(cap) === 'PENDING') {
      // A replayed PayPal-Request-Id can return the original response, so read the current state.
      const current = await this.authed(`/v2/checkout/orders/${providerIntentId}`);
      if (current.ok) {
        const order: any = await current.json();
        const latest = decisiveCapture(order);
        if (latest) { json = order; cap = latest; }
      }
    }
    if (!cap?.id || !cap.amount) {
      const issues = (json.details ?? []).map((d: any) => d.issue).filter(Boolean).join(',');
      throw new Error(`PayPal capture failed (${res.status}): ${json.name ?? json.status ?? ''} ${issues} ${json.message ?? ''}`.replace(/\s+/g, ' ').trim());
    }
    const outcome = captureOutcome(cap);
    if (outcome === 'FAILED') throw new CaptureDeclinedError(describeCapture(cap));
    if (outcome === 'PENDING') throw new CapturePendingError(describeCapture(cap));
    const amount = cap.amount;
    const payerObj = json.payer ?? {};
    const ship = json.purchase_units?.[0]?.shipping;
    const addr = ship?.address ?? payerObj.address ?? {};
    const email = payerObj.email_address;
    const phone = payerObj.phone?.phone_number?.national_number;
    const payer = email ? {
      email,
      ...(phone ? { phone } : {}),
      name: ship?.name?.full_name || [payerObj.name?.given_name, payerObj.name?.surname].filter(Boolean).join(' ') || undefined,
      address: {
        line1: addr.address_line_1, line2: addr.address_line_2,
        city: addr.admin_area_2, region: addr.admin_area_1,
        countryCode: addr.country_code, postalCode: addr.postal_code,
      },
    } : undefined;
    return { providerChargeId: cap.id, capturedAmountMinor: Math.round(parseFloat(amount.value) * 100), currencyCode: amount.currency_code, capturedAt: cap.create_time ?? new Date().toISOString(), payer, ...capturedCard(json) };
  }

  async cancel() { return { status: 'CANCELED' }; }

  async getIntent(providerIntentId: string) {
    const res = await this.authed(`/v2/checkout/orders/${providerIntentId}`);
    const json: any = await res.json();
    const cap = decisiveCapture(json);
    if (cap) {
      const outcome = captureOutcome(cap);
      if (outcome !== 'CAPTURED') return { status: outcome };
      const amount = cap.amount ?? { value: '0', currency_code: 'USD' };
      return { status: 'CAPTURED', capture: { providerChargeId: cap.id, capturedAmountMinor: Math.round(parseFloat(amount.value) * 100), currencyCode: amount.currency_code, capturedAt: cap.create_time ?? new Date().toISOString(), ...capturedCard(json) } };
    }
    return { status: json.status };
  }

  async refund(input: { providerChargeId: string; amountMinor: number; currencyCode: string; idempotencyKey: string }): Promise<ProviderRefundResult> {
    const res = await this.authed(`/v2/payments/captures/${input.providerChargeId}/refund`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'PayPal-Request-Id': input.idempotencyKey }, body: JSON.stringify({ amount: { value: (input.amountMinor / 100).toFixed(2), currency_code: input.currencyCode } }) });
    const json: any = await res.json();
    return { providerRefundRef: json.id };
  }

  // PayPal verifies webhooks via an API call (no local HMAC); call verify-webhook-signature.
  async verifyWebhookSignature(rawBody: string, headers: Record<string, string>, _signingSecret: string): Promise<boolean> {
    const res = await this.authed(`/v1/notifications/verify-webhook-signature`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        auth_algo: headers['paypal-auth-algo'],
        cert_url: headers['paypal-cert-url'],
        transmission_id: headers['paypal-transmission-id'],
        transmission_sig: headers['paypal-transmission-sig'],
        transmission_time: headers['paypal-transmission-time'],
        webhook_id: this.cfg.webhookId,
        webhook_event: JSON.parse(rawBody),
      }),
    });
    const json: any = await res.json();
    return json.verification_status === 'SUCCESS';
  }

  parseWebhook(rawBody: string): ParsedWebhook {
    const evt = JSON.parse(rawBody);
    const resource = evt.resource ?? {};
    const amount = resource.amount ?? {};
    return {
      provider: 'PAYPAL',
      providerEventId: evt.id,
      type: PAYPAL_TYPE_MAP[evt.event_type] ?? 'UNKNOWN',
      providerIntentId: resource.supplementary_data?.related_ids?.order_id,
      providerChargeId: resource.id,
      capturedAmountMinor: amount.value ? Math.round(parseFloat(amount.value) * 100) : undefined,
      currencyCode: amount.currency_code,
    };
  }
}
