import { getBasePrisma } from '../lib/db';
import { getTenantPrisma } from '../modules/platform/infra/prisma-tenant-extension';
import { PrismaPaymentIntentRepository } from '../modules/payments/infra/prisma/payment-intent.repository';
import { PrismaTransactionRepository } from '../modules/payments/infra/prisma/transaction.repository';
import { PaymentAccountsAdapter } from '../modules/payments/infra/config/payment-accounts.adapter';
import { createPaymentProvider } from '../modules/payments/infra/providers/provider-factory';
import { CreatePaymentIntentService } from '../modules/payments/application/create-payment-intent.service';
import { ConfirmCardPaymentService } from '../modules/payments/application/confirm-card-payment.service';
import { ConfirmPayPalOrderService } from '../modules/payments/application/confirm-paypal-order.service';
import { IssueRefundService } from '../modules/payments/application/issue-refund.service';
import { GetPaymentStatusService } from '../modules/payments/application/get-payment-status.service';
import { ReconcilePendingIntentsService } from '../modules/payments/application/reconcile-pending-intents.service';
import { CompleteRedirectPaymentService } from '../modules/payments/application/complete-redirect-payment.service';
import { TransactionQueryService } from '../modules/payments/application/transaction-query.service';
import { PrismaTransactionReadAdapter } from '../modules/payments/infra/prisma/transaction-read.adapter';
import { OutboxEventPublisher } from '../modules/platform/infra/outbox-event-publisher';
import { TenantEventPublisher } from '../modules/platform/infra/tenant-event-publisher';
import type { PspSlug } from '../modules/payments/domain/value-objects';
import { resolveIntentAccount, type IntentAccountRef, type ResolvedAccount } from '../lib/payments/resolve-account';
import { listPaymentAccounts } from '../lib/payments/accounts';
import { getBindingFields } from '../lib/adapters/payment/registry';
import type { PaymentProviderPort } from '../modules/payments/application/ports/outbound';
import { getPluginPaymentProvider } from '../lib/plugins/payment-providers';
import { makePluginRuntime } from './plugin-runtime';
import { runCheckoutGuards } from '../lib/checkout/run-checkout-guards';
import { maybeDeferHandoff } from '../lib/storefront/defer-handoff';
import type { PaymentIntent } from '../modules/payments/domain/payment-intent';
import '../lib/adapters/payment/providers';

const accounts = new PaymentAccountsAdapter();
const newId = () => crypto.randomUUID();

// TenantEventPublisher enriches the raw { type, payload } event with the ALS tenantId +
// a fresh eventId/occurredAt before the outbox write (OutboxEventPublisher does NOT).
function eventPublisher() {
  return new TenantEventPublisher(new OutboxEventPublisher(getBasePrisma())) as never;
}

export async function buildPaymentProvider(account: ResolvedAccount): Promise<PaymentProviderPort> {
  const plugin = getPluginPaymentProvider(account.provider);
  if (plugin) return plugin.provider.create(account.config, makePluginRuntime(plugin.pluginName));
  return createPaymentProvider(account.provider as PspSlug, account.config);
}

export const providerForAccount = buildPaymentProvider;

export async function providerForIntent(intent: IntentAccountRef): Promise<PaymentProviderPort> {
  return buildPaymentProvider(await resolveIntentAccount(intent));
}

const WEBHOOK_PARSE_PLACEHOLDER = 'webhook-parse';

// parseWebhook must not need credentials; providers whose factory rejects an empty config get one
// built from an account of the slug (active or not), with per-domain binding fields stubbed.
// Verification always goes through providerForIntent, never this instance.
export async function webhookParserFor(slug: string): Promise<Pick<PaymentProviderPort, 'parseWebhook' | 'webhookAck'> | null> {
  const candidates = await listPaymentAccounts(slug);
  if (candidates.length === 0) return null;
  try {
    return await buildPaymentProvider({ accountId: '', provider: slug, config: {}, bindingSettings: {} });
  } catch (emptyConfigError) {
    let lastError = emptyConfigError;
    for (const candidate of candidates) {
      try {
        const account = await resolveIntentAccount({ provider: slug, accountId: candidate.id, bindingSettings: null });
        const config = { ...account.config };
        for (const { key } of getBindingFields(slug)) if (!config[key]) config[key] = WEBHOOK_PARSE_PLACEHOLDER;
        return await buildPaymentProvider({ ...account, config });
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError;
  }
}

export function makePaymentsCommand() {
  const intentRepo = new PrismaPaymentIntentRepository(getTenantPrisma());
  return new CreatePaymentIntentService({ providerForAccount, intentRepo, accounts, events: eventPublisher(), newIntentId: newId, checkoutGuard: runCheckoutGuards });
}

export function makeConfirmCardPayment() {
  return new ConfirmCardPaymentService({ providerForIntent, intentRepo: new PrismaPaymentIntentRepository(getTenantPrisma()), events: eventPublisher() });
}

export function makeConfirmPayPalOrder() {
  return new ConfirmPayPalOrderService({ providerForIntent, intentRepo: new PrismaPaymentIntentRepository(getTenantPrisma()), events: eventPublisher(), checkoutGuard: runCheckoutGuards });
}

export function makePaymentsRefund() {
  return new IssueRefundService({ providerForIntent, intentRepo: new PrismaPaymentIntentRepository(getTenantPrisma()), txRepo: new PrismaTransactionRepository(getTenantPrisma()), events: eventPublisher(), newRefundId: newId });
}

export function makePaymentsQuery() {
  return new GetPaymentStatusService({ intentRepo: new PrismaPaymentIntentRepository(getTenantPrisma()) });
}

export function makeTransactionQuery() {
  return new TransactionQueryService(new PrismaTransactionReadAdapter(getTenantPrisma() as never));
}

export function makePaymentsReconcile() {
  return new ReconcilePendingIntentsService({ providerForIntent, intentRepo: new PrismaPaymentIntentRepository(getTenantPrisma()), events: eventPublisher(), staleAfterMs: 10 * 60 * 1000, batchSize: 50, expireAfterMs: 24 * 60 * 60 * 1000 });
}

// Whichever source wins the capture (return redirect or provider notification) must decide the
// handoff deferral before the capture event reaches the drain.
async function deferHandoffForUpsell(intent: PaymentIntent): Promise<void> {
  const targets = (intent.checkoutSnapshot as { returnTargets?: { pageId?: unknown; funnelId?: unknown } } | null | undefined)?.returnTargets;
  const pageId = typeof targets?.pageId === 'string' ? targets.pageId : undefined;
  const funnelId = typeof targets?.funnelId === 'string' ? targets.funnelId : undefined;
  await maybeDeferHandoff(intent.saleRef.value, funnelId, pageId);
}

export function makeCompleteRedirectPayment() {
  return new CompleteRedirectPaymentService({
    providerForIntent,
    intentRepo: new PrismaPaymentIntentRepository(getTenantPrisma()),
    events: eventPublisher(),
    beforePublish: deferHandoffForUpsell,
  });
}

// Safety-net deps for capturing abandoned PayPal merged-upsell orders (orders.auto-capture cron).
export function makeDeferredCaptureDeps() {
  return { intentRepo: new PrismaPaymentIntentRepository(getTenantPrisma()), confirm: makeConfirmPayPalOrder() };
}

