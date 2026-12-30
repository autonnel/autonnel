// @vitest-environment node
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkoutConversion, metaLanding, metaView } from './meta-storefront';
import { checkoutRequestInfo, snapshotWithReturnTargets } from './payment-request-context';
import { RecordConversionService } from '@/modules/acquisition-ads/application/record-conversion.service';
import { DispatchPostbackService } from '@/modules/acquisition-ads/application/dispatch-postback.service';
import { handlePaymentCaptured } from '@/modules/acquisition-ads/infra/jobs/payment-captured.subscriber';
import { PrismaPostbackRepository } from '@/modules/acquisition-ads/infra/prisma/postback.repository';
import { MetaConversionApiAdapter } from '@/modules/acquisition-ads/infra/platforms/meta/conversion-api.adapter';
import { ClickIdentifier } from '@/modules/acquisition-ads/domain/value-objects/click-identifier';
import { AttributionTouch } from '@/modules/acquisition-ads/domain/value-objects/attribution-touch';
import type { CheckoutSnapshot } from '@/modules/storefront-checkout/application/checkout-snapshot';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const fbp = 'fb.1.1781000000000.1234567890';
const buyer = {
  channel: 'email' as const, normalized: 'Ada@EXAMPLE.com', hashedIdentity: 'id', phone: '(212) 555-0110',
  fullName: 'Ada Lovelace', address: { countryCode: 'US', city: 'New York', region: 'NY', postalCode: '10001-0899' },
};
const snapshot: CheckoutSnapshot = {
  buyer, visitorId: 'v1', sessionId: 'session', funnelId: 'f1', host: 'checkout.example', locale: 'en',
  lines: [{ variantExternalId: 'sku1', quantity: 2, unitPriceMinor: 4500, currencyCode: 'USD', title: 'Sample', capturedAt: '' }],
};
const request = (cookie = '', headers = {}) => new Request('https://checkout.example/api/checkout/submit', {
  headers: { cookie, referer: 'https://checkout.example/payment?email=secret', 'user-agent': 'Shop Browser', ...headers },
});
const checkout = (req: Request) => snapshotWithReturnTargets(snapshot, checkoutRequestInfo(req, '192.0.2.1', {}))!;

async function run(input: CheckoutSnapshot, broadcast = false) {
  const rows = new Map<string, any>();
  const repo = new PrismaPostbackRepository({
    upsert: async ({ create }) => rows.set(create.id, JSON.parse(JSON.stringify(create))),
    findFirst: async ({ where }) => rows.get(String(where.id)) ?? null,
  });
  const connection = (id: string) => ({
    id, platform: 'FACEBOOK', destinations: [{ id, kind: 'PIXEL', externalId: '123' }], isCapiCapable: () => true,
  });
  const connectionRepo = { list: async () => [connection('d1'), connection('d2')], findById: async (id: string) => connection(id) };
  const events = { publish: async () => {} };
  const touch = AttributionTouch.create({
    landingUrl: 'https://landing.example/?fbclid=abc',
    clickIdentifiers: ClickIdentifier.fromQuery({ fbclid: 'abc' }, { landingUrlTimestampMs: 1781000000000 }),
  });
  const svc = new RecordConversionService({
    connectionRepo, events, postbackRepo: repo, mappingRepo: { findActive: async () => null },
    attributionStore: { get: async () => touch }, jobQueue: { enqueue: async () => {} },
    newId: () => 'p' + rows.size, funnelBindings: { listByFunnel: async () => broadcast ? [] : [{ connectionId: 'd1' }] },
  } as never);
  await handlePaymentCaptured({
    saleRef: 'sale', sessionId: 'session', funnelId: 'f1', capturedAtMs: 1781000100000,
    capturedTotal: { amountMinor: 8999, currencyCode: 'USD' }, ...checkoutConversion(input, 'sale'),
  }, svc);
  const sent: any[] = [];
  const dispatch = new DispatchPostbackService({
    postbackRepo: repo, connectionRepo, events, destinationToConnection: async (id: string) => id,
    tokenCipher: { open: async () => 'token' },
    conversionApiFor: () => new MetaConversionApiAdapter(async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)).data[0]);
      return Response.json({ events_received: 1, fbtrace_id: 'trace' });
    }),
  } as never);
  for (const postbackId of rows.keys()) await dispatch.dispatch({ postbackId });
  return { sent, rows: Array.from(rows.values()) };
}

describe('storefront Meta conversions', () => {
  beforeEach(() => {
    vi.stubEnv('CREDENTIALS_ENCRYPTION_KEY', 'test-only');
    vi.stubEnv('META_ADVANCED_MATCHING', 'true');
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('carries payment data through both snapshots, the job and the actual Meta request', async () => {
    const input = checkout(request('_fbp=' + fbp));
    const { sent, rows } = await run(JSON.parse(JSON.stringify(input)));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({
      action_source: 'website', event_name: 'Purchase', event_id: 'Purchase:session:sale', event_time: 1781000100,
      event_source_url: 'https://checkout.example/payment',
      user_data: {
        em: [hash('ada@example.com')], ph: [hash('12125550110')], fn: [hash('ada')], ln: [hash('lovelace')],
        ct: [hash('newyork')], st: [hash('ny')], zp: [hash('10001')], country: [hash('us')], external_id: [hash('v1')],
        fbc: 'fb.1.1781000000000.abc', fbp, client_ip_address: '192.0.2.1', client_user_agent: 'Shop Browser',
      },
      custom_data: { order_id: 'sale', value: 89.99, currency: 'USD', num_items: 2, content_type: 'product',
        contents: [{ id: 'sku1', quantity: 2, item_price: 45 }] },
    });
    expect(rows[0].attempts[0].eventsReceived).toBe(1);
    expect(JSON.stringify([input.metaRequest, rows])).not.toMatch(/192\.0\.2\.1|Shop Browser|Ada@|555-0110|email=secret/);
  });

  it('honours denial and GPC even when matching is enabled', async () => {
    for (const req of [request('autonnel_ad_consent=denied'), request('', { 'sec-gpc': '1' })]) {
      const { sent, rows } = await run(checkout(req));
      expect(sent).toEqual([]);
      expect(rows[0].eventSnapshot.dispatchContext).toBeNull();
      expect(metaLanding(req, true, () => { throw new Error('unexpected cookie'); })).toEqual({ denied: true });
    }
  });

  it('keeps default and historical events limited and never enriches a broadcast across pixels', async () => {
    const broadcast = await run(checkout(request()), true);
    expect(broadcast.sent).toHaveLength(2);
    vi.stubEnv('META_ADVANCED_MATCHING', '');
    for (const event of [...broadcast.sent, ...(await run(checkout(request()))).sent, ...(await run(snapshot)).sent]) {
      expect(event.user_data).toEqual({ fbc: 'fb.1.1781000000000.abc' });
    }
  });

  it('reuses a first-party browser ID across views and checkout without using it as a click ID', () => {
    const save = vi.fn();
    const ctx = metaLanding(request(), true, save);
    expect(save).toHaveBeenCalledWith(expect.stringMatching(/^fb\.1\.\d{13}\.\d+$/));
    const next = request('_fbp=' + ctx?.fbp);
    expect(metaView(metaLanding(next, true, save), 'v1').meta?.match.fbp).toBe(ctx?.fbp);
    expect(checkout(next).metaRequest?.fbp).toBe(ctx?.fbp);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('keeps a payment start separate from the completed sale and handles international numbers', () => {
    const input = checkout(request('_fbp=' + fbp));
    const event = checkoutConversion({ ...input, buyer: { ...buyer, phone: '+44 20 7946 0123' } });
    expect(event.contactHandle?.phoneSha256).toBe(hash('442079460123'));
    expect(event.meta.items).toEqual([{ id: 'sku1', quantity: 2, itemPriceMinor: 4500 }]);
    expect(event.meta.match?.fbp).toBe(fbp);
    expect(event.meta.orderId).toBeUndefined();
  });

  it('omits placeholder PayPal identity and foreign referrers', () => {
    const input = checkout(request('', { referer: 'https://landing.example/unsafe' }));
    const result = checkoutConversion({ ...input, buyer: { ...buyer, normalized: 'deferred@express.invalid', phone: undefined } });
    expect(result.contactHandle).toBeUndefined();
    expect(result.meta.match?.hashes).toEqual({ external_id: hash('v1') });
    expect(result.sourceUrl).toBe('https://checkout.example/');
  });
});
