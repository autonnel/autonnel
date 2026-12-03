import { Money } from '../../shared-kernel/money';
import { PaymentIntent } from '../domain/payment-intent';
import {
  SaleRef, CaptureMethod, ProviderRef, ClientHandle,
} from '../domain/value-objects';
import type { PspSlug } from '../domain/value-objects';
import { ProviderSelectionPolicy } from '../domain/provider-selection-policy';
import { PaymentEventType } from '../domain/events';
import type { PaymentProviderPort, PaymentIntentRepositoryPort, PaymentAccountsPort, PaymentRequestContext } from './ports/outbound';
import type { ResolvedAccount } from '../../../lib/payments/resolve-account';
import type { DomainEventPublisherPort } from '../../shared-kernel/event-envelope';
import { createLogger } from '../../../lib/logger';
import type { CheckoutGuardInput } from '../../../lib/plugins/types';
import type { CheckoutDenial } from '../../../lib/checkout/run-checkout-guards';
import { guardFieldsFromSnapshot } from './checkout-guard-snapshot';

const logger = createLogger('CreatePaymentIntentService');

export class NoPaymentAccountError extends Error {
  constructor() {
    super('no payment account bound to this domain');
    this.name = 'NoPaymentAccountError';
  }
}

// Matched by name in the checkout adapter, which must not import payments internals.
export class CheckoutBlockedError extends Error {
  constructor(readonly code: string, readonly buyerMessage: string | null, readonly previousOrderUrl: string | null) {
    super(code);
    this.name = 'CheckoutBlockedError';
  }
}

export interface CreatePaymentIntentDeps {
  providerForAccount: (account: ResolvedAccount) => Promise<PaymentProviderPort>;
  intentRepo: PaymentIntentRepositoryPort;
  accounts: PaymentAccountsPort;
  events: DomainEventPublisherPort;
  newIntentId: () => string;
  checkoutGuard?: (input: CheckoutGuardInput) => Promise<CheckoutDenial | null>;
}

export interface CreatePaymentIntentInput {
  domainId: string;
  saleRef: SaleRef;
  amount: Money;
  captureMethod: CaptureMethod;
  provider?: PspSlug;
  // Explicit opt-out for flows the buyer already paid into (one-click upsells).
  skipCheckoutGuard?: boolean;
  // Opaque checkout-time blob; carried onto the intent for later contexts.
  checkoutSnapshot?: unknown;
  context?: PaymentRequestContext;
  // Builds the context once the provider is known (return/notify URLs carry the slug); wins over `context`.
  contextFor?: (provider: PspSlug) => Promise<PaymentRequestContext>;
}

export class CreatePaymentIntentService {
  private readonly selection = new ProviderSelectionPolicy();
  constructor(private readonly deps: CreatePaymentIntentDeps) {}

  async create(input: CreatePaymentIntentInput): Promise<{ intentId: string; provider: PspSlug; clientHandle: ClientHandle; providerIntentId: string }> {
    if (!input.amount.isPositive()) throw new Error('PaymentIntent requires Money > 0');

    const existing = await this.deps.intentRepo.findBySaleRef(input.saleRef.value);
    if (existing && existing.status === 'REQUIRES_PAYMENT' && existing.providerRef) {
      return { intentId: existing.id, provider: existing.provider, clientHandle: ClientHandle.stripeClientSecret(''), providerIntentId: existing.providerRef.providerIntentId };
    }

    if (!input.domainId) throw new NoPaymentAccountError();
    const configured = await this.deps.accounts.forDomain(input.domainId);
    const requested = input.provider ?? configured[0]?.provider;
    const account = configured.find((a) => a.provider === requested);
    if (!account) throw new NoPaymentAccountError();
    const slug = this.selection.select(account.provider, configured.map((a) => a.provider));
    if (this.deps.checkoutGuard && !input.skipCheckoutGuard) {
      const denial = await this.deps.checkoutGuard({
        ...guardFieldsFromSnapshot(input.checkoutSnapshot),
        provider: slug,
        amountMinor: input.amount.amountMinor,
        currencyCode: input.amount.currencyCode,
        stage: 'submit',
        excludeSaleRef: input.saleRef.value,
      });
      if (denial) throw new CheckoutBlockedError(denial.code, denial.message, denial.previousOrderUrl);
    }
    const provider = await this.deps.providerForAccount(account);
    const context = input.contextFor ? await input.contextFor(slug) : input.context;

    const intent = PaymentIntent.create({
      id: this.deps.newIntentId(),
      saleRef: input.saleRef,
      provider: slug,
      amount: input.amount,
      captureMethod: input.captureMethod,
      checkoutSnapshot: input.checkoutSnapshot,
      accountId: account.accountId,
      bindingSettings: account.bindingSettings,
    });

    let created;
    try {
      created = await provider.createIntent({
        amountMinor: input.amount.amountMinor,
        currencyCode: input.amount.currencyCode,
        captureMethod: input.captureMethod,
        idempotencyKey: `create:${input.saleRef.value}`,
        saleRef: input.saleRef.value,
        context,
      });
    } catch (err) {
      const fields = {
        provider: slug,
        saleRef: input.saleRef.value,
        currencyCode: input.amount.currencyCode,
        amountMinor: input.amount.amountMinor,
        error: err,
      };
      if ((err as { buyerFacing?: unknown } | null)?.buyerFacing === true) logger.warn('Payment intent rejected', fields);
      else logger.error('Payment intent creation failed', fields);
      throw err;
    }

    intent.bindProvider(ProviderRef.of(slug, created.providerRef.providerIntentId));
    // Hosted-page payments are in flight once the session exists; PROCESSING lets the reconcile cron finish them.
    if (created.clientHandle.kind === 'redirect_url') intent.markProcessing();
    if (created.vaultCustomerId) intent.setStripeVault({ customerId: created.vaultCustomerId });
    await this.deps.intentRepo.save(intent);
    await this.deps.events.publish({ type: PaymentEventType.PaymentIntentCreated, saleRef: input.saleRef.value, payload: { intentId: intent.id, provider: slug } } as any);

    logger.info('Payment intent created', { intentId: intent.id, provider: slug });
    const handle = ClientHandle.of(slug, created.clientHandle.kind, created.clientHandle.value);
    return { intentId: intent.id, provider: slug, clientHandle: handle, providerIntentId: created.providerRef.providerIntentId };
  }
}
