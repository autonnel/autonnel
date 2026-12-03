import type { APIRoute } from 'astro';
import { makeCompleteRedirectPayment, providerForIntent, webhookParserFor } from '@/composition/make-payments';
import { runCheckoutDrain } from '@/composition/run-checkout-drain';
import { handlePaymentWebhook } from '@/composition/redirect-payment-routes';
import { PrismaPaymentIntentRepository } from '@/modules/payments/infra/prisma/payment-intent.repository';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { getPluginPaymentProvider } from '@/lib/plugins/payment-providers';
import { getCurrentTenantId } from '@/lib/tenant/context';

export const prerender = false;

// Public provider notification endpoint; authenticity comes only from the provider signature,
// checked with the credentials of the account the notified intent was created on.
export const POST: APIRoute = async ({ params, request, locals }) => {
  const slug = (params.provider ?? '').toUpperCase();
  if (!getPluginPaymentProvider(slug)) return new Response('Not Found', { status: 404 });
  const service = makeCompleteRedirectPayment();
  const intents = new PrismaPaymentIntentRepository(getTenantPrisma());
  return handlePaymentWebhook(request, slug, {
    parserFor: webhookParserFor,
    intentFor: (s, providerIntentId) => intents.findByProviderRef(s, providerIntentId),
    providerForIntent,
    apply: (s, parsed) => service.applyWebhook(s, parsed),
    afterCapture: (saleRef) => runCheckoutDrain(getCurrentTenantId(), saleRef, locals),
  });
};
