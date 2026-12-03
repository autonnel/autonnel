import { describe, it, expect, vi, beforeEach } from 'vitest';

const intentFind = vi.fn();
const recordConversion = vi.fn(async () => ({ enqueuedPostbacks: 1 }));
const enroll = vi.fn(async () => {});
const hasRule = vi.fn(async (_trigger: string) => true);

vi.mock('../modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({ paymentIntent: { findFirst: intentFind } }),
}));
vi.mock('./make-acquisition-ads', () => ({ makeAcquisitionAds: async () => ({ recordConversion: { recordConversion } }) }));
vi.mock('./make-ads-deps', () => ({ createAdsDepsForRequest: async () => ({}) }));
vi.mock('./make-recall', () => ({ makeRecall: () => ({ detectAndEnroll: { handle: enroll } }) }));
vi.mock('./make-recall-deps', () => ({ createRecallDepsForRequest: async () => ({}) }));
vi.mock('./funnel-step-conversions', () => ({ hasEnabledRule: (t: string) => hasRule(t) }));

import { deliverInitiatePayment, deliverRecallCheckoutSubmitted } from './checkout-submitted-delivery';
import { DEFERRED_CONTACT_EMAIL } from '../modules/storefront-checkout/domain/value-objects/deferred-contact';

const envelope = {
  eventId: 'e1',
  type: 'CheckoutSubmitted',
  tenantId: 'default',
  occurredAt: '2026-11-19T10:00:00.000Z',
  payload: { saleRef: 'sale_1', sessionId: 'sess_1', hashedIdentity: 'h' },
} as never;

const snapshot = (normalized = 'buyer@example.com') => ({
  buyer: { channel: 'email', normalized, hashedIdentity: 'hash1', fullName: 'B', address: {} },
  sessionId: 'sess_1',
  visitorId: 'vis_1',
  funnelId: 'fn1',
  locale: 'de',
  host: 'shop.example.com',
  lines: [],
});

describe('CheckoutSubmitted delivery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    intentFind.mockResolvedValue({ amountMinor: 4999, currencyCode: 'EUR', checkoutSnapshot: snapshot() });
    hasRule.mockResolvedValue(true);
  });

  it('records InitiatePayment with the intent amount, funnel and hashed buyer', async () => {
    await deliverInitiatePayment(envelope);
    expect(recordConversion).toHaveBeenCalledTimes(1);
    const input = (recordConversion.mock.calls[0] as any[])[0];
    expect(input).toMatchObject({
      trigger: 'InitiatePayment',
      sessionId: 'sess_1',
      saleId: 'sale_1',
      funnelId: 'fn1',
      eventTimeMs: Date.parse('2026-11-19T10:00:00.000Z'),
      sourceUrl: 'https://shop.example.com/',
    });
    expect(input.value).toMatchObject({ amountMinor: 4999, currencyCode: 'EUR' });
    expect(input.contactHandle.emailSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('skips InitiatePayment entirely when nothing maps it', async () => {
    hasRule.mockResolvedValue(false);
    await deliverInitiatePayment(envelope);
    expect(intentFind).not.toHaveBeenCalled();
    expect(recordConversion).not.toHaveBeenCalled();
  });

  it('enrolls the checkout session in recall with the buyer email and locale', async () => {
    await deliverRecallCheckoutSubmitted(envelope);
    expect(enroll).toHaveBeenCalledWith(expect.objectContaining({
      checkoutRef: 'sess_1',
      sessionId: 'sess_1',
      funnelId: 'fn1',
      locale: 'de',
      cartValueMinor: 4999,
      contact: {
        hashedIdentity: 'hash1',
        normalizedEmail: 'buyer@example.com',
        normalizedPhone: undefined,
        consentedChannels: ['email'],
      },
    }));
  });

  it('does not enroll a deferred (PayPal Express placeholder) buyer', async () => {
    intentFind.mockResolvedValue({ amountMinor: 1, currencyCode: 'EUR', checkoutSnapshot: snapshot(DEFERRED_CONTACT_EMAIL) });
    await deliverRecallCheckoutSubmitted(envelope);
    expect(enroll).not.toHaveBeenCalled();
  });

  it('never throws: a recall failure must not hold the outbox row', async () => {
    enroll.mockRejectedValueOnce(new Error('db down'));
    await expect(deliverRecallCheckoutSubmitted(envelope)).resolves.toBeUndefined();
  });
});
