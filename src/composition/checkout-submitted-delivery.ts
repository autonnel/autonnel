import { createHash } from 'crypto';
import type { DomainEventEnvelope } from '../modules/shared-kernel/event-envelope';
import { getTenantPrisma } from '../modules/platform/infra/prisma-tenant-extension';
import { Money } from '../modules/shared-kernel/money';
import type { CheckoutSnapshot } from '../modules/storefront-checkout/application/checkout-snapshot';
import { isDeferredContactNormalized } from '../modules/storefront-checkout/domain/value-objects/deferred-contact';
import { createLogger } from '../lib/logger';
import { makeAcquisitionAds } from './make-acquisition-ads';
import { createAdsDepsForRequest } from './make-ads-deps';
import { makeRecall } from './make-recall';
import { createRecallDepsForRequest } from './make-recall-deps';
import { hasEnabledRule } from './funnel-step-conversions';

const logger = createLogger('CheckoutSubmittedDelivery');

interface CheckoutSubmittedPayload {
  saleRef?: string;
  sessionId?: string;
}

interface SubmittedIntent {
  amountMinor: number;
  currencyCode: string;
  checkoutSnapshot: CheckoutSnapshot | null;
}

async function loadSubmittedIntent(saleRef: string): Promise<SubmittedIntent | null> {
  const db = getTenantPrisma() as unknown as {
    paymentIntent: { findFirst(args: unknown): Promise<SubmittedIntent | null> };
  };
  return db.paymentIntent.findFirst({
    where: { saleRef },
    select: { amountMinor: true, currencyCode: true, checkoutSnapshot: true },
  });
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value.trim().toLowerCase()).digest('hex');
}

function refsOf(envelope: DomainEventEnvelope): { saleRef: string; sessionId: string } | null {
  const p = (envelope.payload ?? {}) as CheckoutSubmittedPayload;
  const saleRef = p.saleRef ?? envelope.correlation?.saleRef;
  const sessionId = p.sessionId ?? envelope.correlation?.sessionId;
  return saleRef && sessionId ? { saleRef, sessionId } : null;
}

// Submit is the moment the buyer commits to paying, so it is the InitiatePayment trigger. The
// event id is per sale: a retried submit creates a new sale and is a new payment attempt.
export async function deliverInitiatePayment(envelope: DomainEventEnvelope, locals?: unknown): Promise<void> {
  const refs = refsOf(envelope);
  if (!refs) return;
  try {
    if (!(await hasEnabledRule('InitiatePayment'))) return;
    const intent = await loadSubmittedIntent(refs.saleRef);
    const snapshot = intent?.checkoutSnapshot;
    if (!intent || !snapshot) return;
    const buyer = snapshot.buyer;
    const contactHandle = isDeferredContactNormalized(buyer.normalized)
      ? undefined
      : buyer.channel === 'email'
        ? { emailSha256: sha256Hex(buyer.normalized) }
        : { phoneSha256: sha256Hex(buyer.normalized) };
    const ads = await makeAcquisitionAds(await createAdsDepsForRequest(locals as never));
    await ads.recordConversion.recordConversion({
      trigger: 'InitiatePayment',
      sessionId: refs.sessionId,
      saleId: refs.saleRef,
      funnelId: snapshot.funnelId ?? '',
      eventTimeMs: new Date(envelope.occurredAt).getTime(),
      value: Money.of(intent.amountMinor, intent.currencyCode),
      sourceUrl: snapshot.host ? `https://${snapshot.host}/` : undefined,
      consentLevel: 'UNKNOWN',
      contactHandle,
    });
  } catch (error) {
    // Non-blocking: a lost InitiatePayment postback must not hold up the outbox row.
    logger.error('InitiatePayment postback failed', { saleRef: refs.saleRef, error });
  }
}

// Every submitted checkout is enrolled; the touch worker re-checks payment by session before each
// send, so a session that is paid later (on this or a retried sale) is never emailed. Enrolling by
// session id dedupes repeated submits of the same checkout.
export async function deliverRecallCheckoutSubmitted(envelope: DomainEventEnvelope, locals?: unknown): Promise<void> {
  const refs = refsOf(envelope);
  if (!refs) return;
  try {
    const intent = await loadSubmittedIntent(refs.saleRef);
    const snapshot = intent?.checkoutSnapshot;
    if (!intent || !snapshot) return;
    const buyer = snapshot.buyer;
    if (!buyer?.normalized || isDeferredContactNormalized(buyer.normalized)) return;
    const isEmail = buyer.channel === 'email';
    const recall = makeRecall(await createRecallDepsForRequest(locals as never));
    await recall.detectAndEnroll.handle({
      checkoutRef: refs.sessionId,
      sessionId: refs.sessionId,
      funnelId: snapshot.funnelId ?? '',
      locale: snapshot.locale ?? 'en',
      cartValueMinor: intent.amountMinor,
      contact: {
        hashedIdentity: buyer.hashedIdentity,
        normalizedEmail: isEmail ? buyer.normalized : undefined,
        normalizedPhone: isEmail ? undefined : buyer.normalized,
        consentedChannels: [isEmail ? 'email' : 'sms'],
      },
      attributionParams: {},
    });
  } catch (error) {
    logger.error('recall enrollment on checkout submit failed (non-blocking)', { sessionId: refs.sessionId, error });
  }
}
