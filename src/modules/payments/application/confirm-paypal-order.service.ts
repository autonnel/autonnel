import type { PaymentIntent } from '../domain/payment-intent';
import { CaptureResult, SaleRef } from '../domain/value-objects';
import { Money } from '../../shared-kernel/money';
import { CaptureResultReconciler, CaptureSource } from '../domain/capture-result-reconciler';
import { CaptureDeclinedError, CapturePendingError } from '../domain/errors';
import { paymentCaptured } from '../domain/events';
import { PaymentIntentStatus } from '../domain/payment-intent-state-machine';
import type { PaymentProviderPort, PaymentIntentRepositoryPort, ProviderCaptureResult } from './ports/outbound';
import type { DomainEventPublisherPort } from '../../shared-kernel/event-envelope';
import { createLogger } from '../../../lib/logger';
import type { CheckoutGuardInput } from '../../../lib/plugins/types';
import { normalizeGuardEmail, type CheckoutDenial } from '../../../lib/checkout/run-checkout-guards';
import { isDeferredContactNormalized } from '../../storefront-checkout/domain/value-objects/deferred-contact';
import { guardFieldsFromSnapshot, snapshotBuyerNormalized } from './checkout-guard-snapshot';

const logger = createLogger('ConfirmPayPalOrderService');

export interface ConfirmPayPalOrderDeps {
  providerForIntent: (intent: PaymentIntent) => Promise<PaymentProviderPort>;
  intentRepo: PaymentIntentRepositoryPort;
  events: DomainEventPublisherPort;
  checkoutGuard?: (input: CheckoutGuardInput) => Promise<CheckoutDenial | null>;
}

export interface ApproveInput {
  saleRef: string;
  payerId?: string;
  idempotencyKey?: string;
  // Merged-upsell funnels: hold capture (mark AUTHORIZED) so accepted upsells can be PATCHed into
  // the same order before a single final capture. The order is NOT created until that capture.
  defer?: boolean;
}

export type ConfirmPayPalOrderResult =
  | { status: 'succeeded'; deferred?: boolean }
  | { status: 'pending' }
  | { status: 'failed'; error?: string; message?: string; previousOrderUrl?: string | null };

export class ConfirmPayPalOrderService {
  private readonly reconciler = new CaptureResultReconciler();
  constructor(private readonly deps: ConfirmPayPalOrderDeps) {}

  async approve(input: ApproveInput): Promise<ConfirmPayPalOrderResult> {
    const intent = await this.deps.intentRepo.findBySaleRef(input.saleRef);
    if (!intent?.providerRef) return { status: 'failed', error: 'intent_not_found' };
    if (intent.status === PaymentIntentStatus.CAPTURED) return { status: 'succeeded' };
    // A terminal intent can never take the capture, so the provider must not be charged for it.
    if (intent.status === PaymentIntentStatus.CANCELED) return { status: 'failed', error: 'intent_canceled' };
    if (intent.status === PaymentIntentStatus.FAILED) return { status: 'failed', error: 'intent_failed' };

    const denial = await this.denialForDeferredBuyer(intent);
    if (denial) {
      intent.markCanceled();
      intent.setCaptureDeferred(false);
      await this.deps.intentRepo.save(intent);
      logger.info('PayPal order blocked by checkout guard', { saleRef: input.saleRef, code: denial.code });
      return { status: 'failed', error: denial.code, message: denial.message ?? undefined, previousOrderUrl: denial.previousOrderUrl };
    }

    if (input.defer) {
      if (intent.status !== PaymentIntentStatus.AUTHORIZED) intent.markAuthorized();
      intent.setCaptureDeferred(true);
      await this.deps.intentRepo.save(intent);
      logger.info('PayPal order approved, capture deferred for upsells', { saleRef: input.saleRef });
      return { status: 'succeeded', deferred: true };
    }

    return this.captureAndPublish(intent, input.idempotencyKey);
  }

  // Express intents are created with a placeholder buyer, so the submit-time guard could not see the
  // real email; re-check with the payer email before anything is captured. Fails open.
  private async denialForDeferredBuyer(intent: PaymentIntent): Promise<CheckoutDenial | null> {
    const guard = this.deps.checkoutGuard;
    const normalized = snapshotBuyerNormalized(intent.checkoutSnapshot);
    if (!guard || !normalized || !isDeferredContactNormalized(normalized)) return null;
    try {
      const provider = await this.deps.providerForIntent(intent);
      const payerEmail = provider.getPayerEmail ? await provider.getPayerEmail(intent.providerRef!.providerIntentId) : null;
      const email = normalizeGuardEmail(payerEmail);
      if (!email) return null;
      return await guard({
        ...guardFieldsFromSnapshot(intent.checkoutSnapshot),
        email,
        provider: intent.provider,
        amountMinor: intent.amount.amountMinor,
        currencyCode: intent.amount.currencyCode,
        stage: 'approve',
        excludeSaleRef: intent.saleRef.value,
      });
    } catch (err) {
      logger.warn('PayPal approve guard check failed, continuing', { saleRef: intent.saleRef.value, error: err });
      return null;
    }
  }

  // Final capture of a deferred (AUTHORIZED) order — from the last upsell step or the safety-net cron.
  async captureNow(input: { saleRef: string; idempotencyKey?: string }): Promise<ConfirmPayPalOrderResult> {
    const intent = await this.deps.intentRepo.findBySaleRef(input.saleRef);
    if (!intent?.providerRef) return { status: 'failed', error: 'intent_not_found' };
    if (intent.status === PaymentIntentStatus.CAPTURED) return { status: 'succeeded' };
    if (intent.status !== PaymentIntentStatus.AUTHORIZED) return { status: 'failed', error: 'not_authorized' };
    return this.captureAndPublish(intent, input.idempotencyKey);
  }

  private async captureAndPublish(intent: PaymentIntent, idempotencyKey?: string): Promise<ConfirmPayPalOrderResult> {
    const provider = await this.deps.providerForIntent(intent);
    const idemKey = idempotencyKey ?? `capture:${intent.providerRef!.providerIntentId}`;
    let capture: ProviderCaptureResult;
    try {
      capture = await provider.capture(intent.providerRef!.providerIntentId, idemKey);
    } catch (err) {
      if (err instanceof CaptureDeclinedError) return this.recordDeclined(intent, err);
      if (err instanceof CapturePendingError) return this.recordPending(intent, err);
      throw err;
    }

    const captureResult = CaptureResult.of({
      providerChargeId: capture.providerChargeId,
      capturedAmount: Money.of(capture.capturedAmountMinor, capture.currencyCode),
      cardBrand: capture.cardBrand,
      last4: capture.last4,
      capturedAt: new Date(capture.capturedAt),
      payer: capture.payer,
    });
    const outcome = this.reconciler.reconcile({ existing: intent.captureResult, incoming: captureResult, source: CaptureSource.SYNC });
    if (!outcome.shouldApply) return { status: 'succeeded' };

    intent.setCaptureDeferred(false);
    intent.markCaptured(captureResult);
    await this.deps.intentRepo.save(intent);
    await this.deps.events.publish(
      paymentCaptured({ saleRef: SaleRef.of(intent.saleRef.value), captureResult, idempotencyKey: idemKey }) as never,
    );
    logger.info('PayPal order captured', { saleRef: intent.saleRef.value });
    return { status: 'succeeded' };
  }

  private async recordDeclined(intent: PaymentIntent, err: CaptureDeclinedError): Promise<ConfirmPayPalOrderResult> {
    intent.markFailed();
    intent.setCaptureDeferred(false);
    await this.deps.intentRepo.save(intent);
    logger.warn('PayPal capture declined', { saleRef: intent.saleRef.value, error: err.message });
    return { status: 'failed', error: 'payment_declined' };
  }

  // Kept as a deferred capture so the orders.auto-capture sweep checks it again until PayPal decides.
  private async recordPending(intent: PaymentIntent, err: CapturePendingError): Promise<ConfirmPayPalOrderResult> {
    if (intent.status !== PaymentIntentStatus.AUTHORIZED) intent.markAuthorized();
    intent.setCaptureDeferred(true);
    await this.deps.intentRepo.save(intent);
    logger.warn('PayPal capture pending', { saleRef: intent.saleRef.value, error: err.message });
    return { status: 'pending' };
  }
}
